'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { buildGoBinary } = require('./helpers/synthetic.cjs');
const { CLI, makeTmpDir, runCli, body } = require('./helpers/common.cjs');
const { listBackups, sha256 } = require('../lib/fileops.cjs');

// Named agy.exe so interactive --stop never touches a real Antigravity install.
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

function runInteractive(args, input) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8', timeout: 60000, windowsHide: true, input,
  });
  return {
    code: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error || null,
  };
}

function setup(t) {
  const dir = makeTmpDir('agpatch-interactive-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'agy.exe');
  const stock = stockAgy();
  fs.writeFileSync(file, stock);
  return { dir, file, stock };
}

test('interactive: Enter patches a stock target and keeps the window open', (t) => {
  const { file, stock } = setup(t);
  const r = runInteractive(['--interactive', '--path', file], '\n\n');
  assert.equal(r.error, null);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /interactive mode/);
  assert.match(r.stdout, /Patch now\?/);
  assert.match(r.stdout, /patched\s+.*agy\.exe/);
  assert.match(r.stdout, /Press Enter to exit/);
  const after = fs.readFileSync(file);
  assert.notEqual(sha256(after), sha256(stock));
  assert.equal(listBackups(file).length, 1);

  // Second interactive run sees a patched target and offers restore (default: exit).
  const again = runInteractive(['--interactive', '--path', file], '\n');
  assert.equal(again.code, 0);
  assert.match(again.stdout, /already applied/);
  assert.deepEqual(fs.readFileSync(file), after);
});

test('interactive: cancel, unknown choice and EOF never modify the target', (t) => {
  const { file, stock } = setup(t);
  const before = sha256(stock);

  let r = runInteractive(['--interactive', '--path', file], 'n\n\n');
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Press Enter to exit/);
  assert.equal(sha256(fs.readFileSync(file)), before);

  r = runInteractive(['--interactive', '--path', file], '');
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Cancelled \(no input\)/);
  assert.equal(sha256(fs.readFileSync(file)), before);

  r = runInteractive(['--interactive', '--path', file], 'x\n\n');
  assert.equal(r.code, 1);
  assert.match(r.stdout, /Unknown choice: x/);
  assert.equal(sha256(fs.readFileSync(file)), before);
  assert.equal(listBackups(file).length, 0);
});

test('interactive: R + Enter restores a patched target from its backup', (t) => {
  const { file, stock } = setup(t);
  const patchRun = runCli(['--path', file, '--quiet']);
  assert.equal(patchRun.code, 0, patchRun.stderr);
  const patched = fs.readFileSync(file);
  assert.notEqual(sha256(patched), sha256(stock));

  const r = runInteractive(['--interactive', '--path', file], 'r\n\n');
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /restored\s+.*agy\.exe/);
  assert.deepEqual(fs.readFileSync(file), stock);
});

test('interactive: flag validation', () => {
  let r = runInteractive(['--interactive', '--check'], '');
  assert.equal(r.code, 1);
  assert.match(r.stderr, /--interactive cannot be combined with --check/);
  r = runInteractive(['gemini', '--interactive'], '');
  assert.equal(r.code, 1);
  assert.match(r.stderr, /only for Antigravity\/agy/);
});
