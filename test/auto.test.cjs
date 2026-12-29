'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const { buildGoBinary } = require('./helpers/synthetic.cjs');
const { makeTmpDir, runCli, body } = require('./helpers/common.cjs');
const { listBackups, sha256 } = require('../lib/fileops.cjs');
const { matchingProcesses } = require('../lib/processes.cjs');
const { runAutomatic } = require('../lib/cli.cjs');
const { openUrl, openFile, GITHUB_URL } = require('../lib/browser.cjs');
const { writeThanksPage, renderThanksPage, GITHUB_PROFILE_URL } = require('../lib/thanks.cjs');

const THANKS_URL = 'file:///tmp/agpatch-thanks.html';

function stockAgy() {
  return buildGoBinary({
    format: 'pe',
    arch: 'x64',
    functions: [
      { name: 'main.main', body: body(0x40, 0xcc) },
      { name: 'authclient.unifiedLoginEnabled', body: body(0xa0, 0x90) },
      {
        name: 'authclient.(*PersonalAuthValidator).Validate',
        body: body(0x3e0, 0x90, [[0x142, [0x80, 0x78, 0x08, 0x00, 0x74, 0x47]]]),
      },
    ],
  });
}

function unsupportedAgy() {
  return buildGoBinary({
    format: 'pe',
    arch: 'x64',
    functions: [
      { name: 'main.main', body: body(0x40, 0xcc) },
      { name: 'authclient.unifiedLoginEnabled', body: body(0xa0, 0x90) },
      { name: 'authclient.(*PersonalAuthValidator).Validate', body: body(0x3e0, 0x90) },
    ],
  });
}

function setup(t, data = stockAgy()) {
  const dir = makeTmpDir('agpatch-auto-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'agy.exe');
  fs.writeFileSync(file, data);
  return { dir, file, stock: data };
}

test('automatic mode: patches without prompts and prints the GitHub link', (t) => {
  const { file, stock } = setup(t);
  const r = runCli(['--auto', '--path', file, '--no-browser']);
  assert.equal(r.error, null);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /automatic mode/);
  assert.match(r.stdout, /Patching\.\.\./);
  assert.doesNotMatch(r.stdout, /Patch now\?/);
  assert.doesNotMatch(r.stdout, /Press Enter to exit/);
  assert.match(r.stdout, /patched\s+.*agy\.exe/);
  assert.match(r.stdout, /star the project on GitHub/);
  assert.ok(r.stdout.includes(GITHUB_URL));
  assert.notEqual(sha256(fs.readFileSync(file)), sha256(stock));
  assert.equal(listBackups(file).length, 1);

  // Running it again on a patched target does nothing and creates no new backup.
  const again = runCli(['--auto', '--path', file, '--no-browser']);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, /Already patched\. Nothing to do\./);
  assert.doesNotMatch(again.stdout, /star the project on GitHub/);
  assert.equal(listBackups(file).length, 1);
});

test('automatic mode: unsupported target is left untouched', (t) => {
  const data = unsupportedAgy();
  const { file } = setup(t, data);
  const r = runCli(['--auto', '--path', file, '--no-browser']);
  assert.equal(r.code, 3, r.stderr);
  assert.match(r.stdout, /Nothing can be patched automatically/);
  assert.deepEqual(fs.readFileSync(file), data);
  assert.equal(listBackups(file).length, 0);
});

test('automatic mode: flag validation', () => {
  let r = runCli(['--auto', '--check']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /--auto cannot be combined with --check/);
  r = runCli(['gemini', '--auto']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /--auto is only for Antigravity\/agy binaries/);
  r = runCli(['--auto', '--interactive']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /cannot be combined/);
});

test('automatic mode: requests stop + launch and opens the thank-you page only after a change', async () => {
  const logs = [];
  const calls = [];
  const opened = [];
  let waits = 0;
  let pages = 0;
  const code = await runAutomatic({ paths: ['X'] }, {
    check: () => ({ command: 'check', ok: false, status: 'stock', exitCode: 2, targets: [{ kind: 'agy', path: 'X', status: 'stock' }] }),
    patch: async (options) => {
      calls.push(options);
      return { command: 'patch', ok: true, status: 'patched', exitCode: 0, targets: [{ kind: 'agy', path: 'X', changed: true, status: 'patched' }] };
    },
    createThanksPage: () => { pages += 1; return { file: 'X', url: THANKS_URL, html: '' }; },
    openBrowser: (url) => { opened.push(url); return true; },
    waitForExit: async () => { waits += 1; },
    print: (line = '') => logs.push(line),
  });
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].stop, true);
  assert.equal(calls[0].launch, true);
  assert.equal(calls[0].backup, true);
  assert.equal(calls[0].noResign, false);
  assert.equal(calls[0].dryRun, false);
  assert.equal(pages, 1);
  assert.deepEqual(opened, [THANKS_URL]);
  assert.match(logs.join('\n'), /star the project on GitHub/);
  assert.equal(waits, 0);

  // If the local page cannot be created, the repository is opened directly.
  const fallback = [];
  const fallbackCode = await runAutomatic({ paths: ['X'] }, {
    check: () => ({ command: 'check', status: 'stock', exitCode: 2, targets: [{ kind: 'agy', status: 'stock' }] }),
    patch: async () => ({ command: 'patch', ok: true, status: 'patched', exitCode: 0, targets: [{ changed: true }] }),
    createThanksPage: () => { throw new Error('disk full'); },
    openBrowser: (url) => { fallback.push(url); return true; },
    print: () => {},
  });
  assert.equal(fallbackCode, 0);
  assert.deepEqual(fallback, [GITHUB_URL]);
});

test('automatic mode: no browser when disabled, already patched, or failed', async () => {
  const opened = [];
  let waits = 0;
  let patchCalls = 0;
  let pages = 0;
  const commonDeps = {
    createThanksPage: () => { pages += 1; return { file: 'X', url: THANKS_URL, html: '' }; },
    openBrowser: (url) => { opened.push(url); return true; },
    waitForExit: async () => { waits += 1; },
    print: () => {},
  };

  // Disabled browser: patch still advertises the link but does not open it.
  let code = await runAutomatic({ paths: ['X'], noBrowser: true }, {
    ...commonDeps,
    check: () => ({ command: 'check', status: 'stock', exitCode: 2, targets: [{ kind: 'agy', status: 'stock' }] }),
    patch: async () => { patchCalls += 1; return { command: 'patch', ok: true, status: 'patched', exitCode: 0, targets: [{ changed: true }] }; },
  });
  assert.equal(code, 0);
  assert.equal(patchCalls, 1);
  assert.equal(pages, 0);
  assert.deepEqual(opened, []);
  assert.equal(waits, 0);

  // Already patched: patch and browser are skipped, window wait happens (TTY safe via mock).
  code = await runAutomatic({ paths: ['X'] }, {
    ...commonDeps,
    check: () => ({ command: 'check', ok: true, status: 'patched', exitCode: 0, targets: [{ kind: 'agy', status: 'patched' }] }),
    patch: async () => { patchCalls += 1; return {}; },
  });
  assert.equal(code, 0);
  assert.equal(patchCalls, 1);
  assert.deepEqual(opened, []);
  assert.equal(waits, 1);

  // Failed patch: no browser.
  code = await runAutomatic({ paths: ['X'] }, {
    ...commonDeps,
    check: () => ({ command: 'check', status: 'stock', exitCode: 2, targets: [{ kind: 'agy', status: 'stock' }] }),
    patch: async () => ({ command: 'patch', ok: false, status: 'error', exitCode: 1, targets: [] }),
  });
  assert.equal(code, 1);
  assert.deepEqual(opened, []);
  assert.equal(waits, 2);

  // Unsupported: no patch call, no browser.
  code = await runAutomatic({ paths: ['X'] }, {
    ...commonDeps,
    check: () => ({ command: 'check', status: 'unsupported', exitCode: 3, targets: [{ kind: 'agy', status: 'unsupported' }] }),
    patch: async () => { patchCalls += 1; return {}; },
  });
  assert.equal(code, 3);
  assert.equal(patchCalls, 1);
  assert.deepEqual(opened, []);
  assert.equal(waits, 3);
});

test('automatic mode: already patched offers restore with R + Enter', async () => {
  const restoreCalls = [];
  const logs = [];
  let waits = 0;
  const restoreResult = {
    command: 'restore', ok: true, status: 'stock', exitCode: 0,
    targets: [{ status: 'stock', restored: true, changed: true, backup: 'b' }],
  };
  let code = await runAutomatic({ paths: ['X'] }, {
    check: () => ({ command: 'check', ok: true, status: 'patched', exitCode: 0, targets: [{ kind: 'agy', path: 'X', status: 'patched' }] }),
    askRestore: async () => 'R',
    restore: async (options) => { restoreCalls.push(options); return restoreResult; },
    waitForExit: async () => { waits += 1; },
    print: (line = '') => logs.push(line),
  });
  assert.equal(code, 0);
  assert.equal(restoreCalls.length, 1);
  assert.deepEqual(restoreCalls[0].paths, ['X']);
  assert.equal(restoreCalls[0].stop, true);
  assert.equal(restoreCalls[0].launch, true);
  assert.equal(restoreCalls[0].dryRun, false);
  assert.equal(waits, 1);
  assert.match(logs.join('\n'), /Already patched/);
  assert.match(logs.join('\n'), /restored/);

  // Just Enter exits without restoring.
  const noCalls = [];
  waits = 0;
  code = await runAutomatic({ paths: ['X'] }, {
    check: () => ({ command: 'check', ok: true, status: 'patched', exitCode: 0, targets: [{ kind: 'agy', path: 'X', status: 'patched' }] }),
    askRestore: async () => '',
    restore: async (options) => { noCalls.push(options); return restoreResult; },
    waitForExit: async () => { waits += 1; },
    print: () => {},
  });
  assert.equal(code, 0);
  assert.equal(noCalls.length, 0);
  assert.equal(waits, 1);
});

test('browser helper: platform commands and URL validation', () => {
  const calls = [];
  const fakeSpawn = (command, args, options) => {
    calls.push({ command, args, options });
    return { on() {}, unref() {} };
  };
  assert.equal(openUrl(GITHUB_URL, { platform: 'win32', spawn: fakeSpawn }), true);
  assert.equal(openUrl(GITHUB_URL, { platform: 'darwin', spawn: fakeSpawn }), true);
  assert.equal(openUrl(GITHUB_URL, { platform: 'linux', spawn: fakeSpawn }), true);
  assert.match(calls[0].command, /cmd(\.exe)?$/i);
  assert.deepEqual(calls[0].args.slice(0, 4), ['/d', '/c', 'start', '']);
  assert.equal(calls[0].args[4], GITHUB_URL);
  assert.equal(calls[1].command, 'open');
  assert.deepEqual(calls[1].args, [GITHUB_URL]);
  assert.equal(calls[2].command, 'xdg-open');
  assert.deepEqual(calls[2].args, [GITHUB_URL]);
  for (const c of calls) assert.equal(c.options.detached, true);

  assert.equal(openUrl('file:///C:/Windows/System32/calc.exe', { platform: 'linux', spawn: fakeSpawn }), false);
  assert.equal(openUrl('javascript:alert(1)', { platform: 'win32', spawn: fakeSpawn }), false);
  assert.equal(openUrl('https://example.com/" onmouseover="x', { platform: 'win32', spawn: fakeSpawn }), false);
  assert.equal(openUrl(GITHUB_URL, { platform: 'linux', spawn: () => { throw new Error('boom'); } }), false);

  // Local files are opened through file:// URLs, missing paths are rejected.
  const dir = makeTmpDir('agpatch-openfile-');
  try {
    const page = path.join(dir, 'thanks page.html');
    fs.writeFileSync(page, '<h1>ok</h1>', 'utf8');
    const fileCalls = [];
    const fakeSpawn2 = (command, args, options) => {
      fileCalls.push({ command, args, options });
      return { on() {}, unref() {} };
    };
    assert.equal(openFile(page, { platform: 'win32', spawn: fakeSpawn2 }), true);
    assert.equal(openFile(page, { platform: 'darwin', spawn: fakeSpawn2 }), true);
    assert.equal(openFile(page, { platform: 'linux', spawn: fakeSpawn2 }), true);
    assert.match(fileCalls[0].args[4], /^file:\/\/\/.*thanks%20page\.html$/);
    assert.equal(fileCalls[1].command, 'open');
    assert.equal(fileCalls[2].command, 'xdg-open');
    assert.equal(openFile(path.join(dir, 'missing.html'), { platform: 'linux', spawn: fakeSpawn2 }), false);
    assert.equal(openFile(dir, { platform: 'linux', spawn: fakeSpawn2 }), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('thanks page: local HTML with Russian heading and GitHub links', (t) => {
  const dir = makeTmpDir('agpatch-thanks-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const page = writeThanksPage({ dir });
  assert.equal(fs.existsSync(page.file), true);
  assert.match(page.url, /^file:\/\//);
  const html = fs.readFileSync(page.file, 'utf8');
  assert.equal(html, page.html);
  assert.equal(html, renderThanksPage());
  assert.ok(Buffer.byteLength(html, 'utf8') <= 30 * 1024);
  assert.ok(html.includes('Поставь звезду и подпишись, пожалуйста!'));
  assert.ok(html.includes(GITHUB_URL));
  assert.ok(html.includes(GITHUB_PROFILE_URL));
  assert.ok(html.includes('href="https://github.com/fawk-qp/local-utils"'));
  assert.ok(html.includes('href="https://github.com/fawk-qp"'));
  assert.ok(html.includes('rel="icon" type="image/svg+xml" href="data:image/svg+xml,'));
  assert.ok(html.includes('prefers-reduced-motion'));
  assert.equal(html.includes('<script'), false);
  assert.equal(html.includes('http://'), false);
  const urls = html.match(/https:\/\/[^\s"'<>]+/g) || [];
  assert.ok(urls.length >= 2);
  for (const u of urls) {
    assert.ok(u === GITHUB_URL || u === GITHUB_PROFILE_URL, `unexpected URL in thanks page: ${u}`);
  }
});

test('automatic mode: closes a running target process before patching', { skip: process.platform !== 'win32' }, async (t) => {
  const { dir, file, stock } = setup(t);
  const runnerDir = path.join(dir, 'runner');
  fs.mkdirSync(runnerDir);
  const fakeAgy = path.join(runnerDir, 'agy.exe');
  fs.copyFileSync(process.execPath, fakeAgy);
  const child = spawn(fakeAgy, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  t.after(() => { try { child.kill(); } catch { /* already dead */ } });

  let seen = false;
  for (let i = 0; i < 40; i++) {
    if (matchingProcesses(['agy']).some((p) => p.pid === child.pid)) { seen = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(seen, true, 'fake agy.exe process did not appear');

  const r = runCli(['--auto', '--path', file, '--no-browser']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Stopping 1 process\(es\): agy\.exe#\d+/);
  assert.match(r.stdout, /patched\s+.*agy\.exe/);
  assert.notEqual(sha256(fs.readFileSync(file)), sha256(stock));
  let alive = true;
  for (let i = 0; i < 20; i++) {
    if (!matchingProcesses(['agy']).some((p) => p.pid === child.pid)) { alive = false; break; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(alive, false, 'running agy.exe process should have been stopped');
});
