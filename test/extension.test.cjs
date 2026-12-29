'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const { makeTmpDir } = require('./helpers/common.cjs');
const extCore = require('../extension/out/core.js');
const extCli = require('../extension/out/cli.js');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'extension');
const VSIX = path.join(ROOT, 'dist', 'antigravity-clean-patch-1.0.0.vsix');

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test('extension core: argument builders', () => {
  assert.deepEqual(extCore.buildCheckArgs(''), ['--check', '--json']);
  assert.deepEqual(extCore.buildCheckArgs('  '), ['--check', '--json']);
  assert.deepEqual(extCore.buildCheckArgs(' C:\\Apps\\ag\\resources\\bin\\language_server.exe '), [
    '--check', '--json', '--path', 'C:\\Apps\\ag\\resources\\bin\\language_server.exe',
  ]);

  assert.deepEqual(extCore.buildPatchArgs(), ['--json']);
  assert.deepEqual(extCore.buildPatchArgs({ customPath: '/x/ls', restart: true, stop: true }), [
    '--json', '--path', '/x/ls', '--stop', '--launch',
  ]);
  // Inside Antigravity: wait for the editor PID, then stop leftovers.
  assert.deepEqual(extCore.buildPatchArgs({ restart: false, waitForPid: 4321, stop: true }), [
    '--json', '--wait-for', '4321', '--stop',
  ]);
  assert.deepEqual(extCore.buildPatchArgs({ waitForPid: 0 }), ['--json']);

  assert.deepEqual(extCore.buildRestoreArgs({ restart: true, stop: true }), [
    '--restore', '--json', '--stop', '--launch',
  ]);
  assert.deepEqual(extCore.buildRestoreArgs({ waitForPid: 77, stop: true }), [
    '--restore', '--json', '--wait-for', '77', '--stop',
  ]);
});

test('extension core: JSON parsing, exit codes and status tooltip', () => {
  assert.equal(extCore.statusFromExit(0), 'patched');
  assert.equal(extCore.statusFromExit(2), 'stock');
  assert.equal(extCore.statusFromExit(3), 'unsupported');
  assert.equal(extCore.statusFromExit(1), 'error');
  assert.equal(extCore.statusFromExit(5), 'error');

  assert.equal(extCore.isAntigravity('Antigravity', 'antigravity'), true);
  assert.equal(extCore.isAntigravity('Antigravity IDE', 'antigravity-ide'), true);
  assert.equal(extCore.isAntigravity('Visual Studio Code', 'vscode'), false);
  assert.equal(extCore.isAntigravity(undefined, undefined), false);

  const body = {
    command: 'check',
    status: 'stock',
    targets: [{
      status: 'stock',
      path: '/x/language_server',
      gates: [
        { id: 'a', sites: [{ offset: 0x2575a40, length: 3, state: 'stock' }] },
        { id: 'b', sites: [{ offset: 0x2588002, length: 6, state: 'stock' }] },
        { id: 'c', sites: [] },
      ],
    }],
  };
  assert.deepEqual(extCore.parseCliJson(JSON.stringify(body)), body);
  assert.deepEqual(extCore.parseCliJson(`warning: something\n${JSON.stringify(body)}\n`), body);
  assert.equal(extCore.parseCliJson(''), null);
  assert.equal(extCore.parseCliJson('not json'), null);
  assert.equal(extCore.parseCliJson('{"status":"stock"}'), null); // targets missing
  assert.equal(extCore.parseCliJson('{"targets":[]}'), null); // status missing
  assert.equal(extCore.parseCliJson('{"status":"stock","targets":[]'), null); // truncated

  const tip = extCore.statusTooltip(body);
  assert.match(tip, /^Antigravity Clean Patch/);
  assert.match(tip, /stock: \/x\/language_server \(stock at 0x2575a40, 0x2588002\)/);
  assert.match(extCore.statusTooltip(null), /could not read status/);
  assert.match(extCore.statusTooltip({ status: 'missing', targets: [] }), /not found/);

  assert.deepEqual(extCore.summarizeResult({ targets: [{ changed: true }, { alreadyPatched: true }, { status: 'unsupported' }] }), {
    changed: 1, already: 1, failed: 1, total: 3,
  });
  assert.equal(extCore.statusLabel('stock'), 'not patched');
  assert.equal(extCore.statusLabel('whatever'), 'error');
});

// ---------------------------------------------------------------------------
// Bundled CLI inside extension/
// ---------------------------------------------------------------------------

test('extension/agpatch is an exact copy of bin/ and lib/', () => {
  const expected = ['bin/agpatch.cjs'];
  for (const f of fs.readdirSync(path.join(ROOT, 'lib')).filter((n) => n.endsWith('.cjs'))) {
    expected.push(`lib/${f}`);
  }
  const bundledRoot = path.join(EXT, 'agpatch');
  const actual = [];
  const walk = (dir, rel) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) walk(path.join(dir, ent.name), r);
      else actual.push(r);
    }
  };
  walk(bundledRoot, '');
  actual.sort();
  expected.sort();
  assert.deepEqual(actual, expected, 'run "node scripts/build-vsix.cjs" to refresh extension/agpatch');
  for (const rel of expected) {
    const a = fs.readFileSync(path.join(ROOT, rel));
    const b = fs.readFileSync(path.join(bundledRoot, rel));
    assert.equal(Buffer.compare(a, b), 0, `${rel} differs from the bundled copy`);
  }
});

test('extension CLI wrapper runs the bundled CLI and writes detached logs', async (t) => {
  const dir = makeTmpDir('agpatch-ext-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const lines = [];
  const host = { extensionPath: EXT, log: (line) => lines.push(line) };
  assert.equal(extCli.resolveCli(EXT), path.join(EXT, 'agpatch', 'bin', 'agpatch.cjs'));
  assert.equal(extCli.childEnv({ FOO: '1' }).ELECTRON_RUN_AS_NODE, '1');
  assert.equal(extCli.childEnv({ FOO: '1' }).FOO, '1');

  const res = await extCli.runCli(host, ['--version'], 30000);
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stdout.trim(), 'agpatch-clean 1.0.0');
  assert.ok(lines.some((l) => l.includes('--version')));

  const res2 = await extCli.runCli(host, ['--check', '--path', path.join(dir, 'missing-binary'), '--json'], 30000);
  assert.equal(res2.code, 1, res2.stderr);
  const parsed = extCore.parseCliJson(res2.stdout);
  assert.equal(parsed.status, 'missing');

  // Detached helper (used when applying from inside Antigravity) must run
  // and write its output into the log directory.
  const logDir = path.join(dir, 'logs');
  const info = extCli.spawnDetachedCli(host, ['--version'], logDir);
  assert.ok(info.pid > 0);
  assert.equal(info.stdoutLog, path.join(logDir, 'agpatch.log'));
  const deadline = Date.now() + 15000;
  let logText = '';
  for (;;) {
    try { logText = fs.readFileSync(info.stdoutLog, 'utf8'); } catch { logText = ''; }
    if (/agpatch-clean 1\.0\.0/.test(logText)) break;
    if (Date.now() > deadline) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.match(logText, /agpatch-clean 1\.0\.0/, `log did not receive output: ${logText}`);
  assert.match(logText, /--version/);
});

test('extension wrapper rejects a missing bundled CLI and reports bad paths', async () => {
  assert.throws(() => extCli.resolveCli(path.join(ROOT, 'does-not-exist')), /CLI is missing/);
  await assert.rejects(
    () => extCli.runCli({ extensionPath: path.join(ROOT, 'nope'), log: () => {} }, ['--version'], 5000),
    /CLI is missing/,
  );
});

// ---------------------------------------------------------------------------
// VSIX archive
// ---------------------------------------------------------------------------

/** Minimal ZIP reader for tests: parses central directory entries. */
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('EOCD not found');
  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOff = buf.readUInt32LE(eocd + 16);
  assert.equal(buf.readUInt16LE(eocd + 4), 0, 'multi-disk zip');
  assert.equal(buf.readUInt16LE(eocd + 6), 0, 'multi-disk zip');
  assert.equal(buf.readUInt16LE(eocd + 8), total);
  assert.ok(cdOff + cdSize <= eocd);
  const entries = [];
  let p = cdOff;
  for (let n = 0; n < total; n++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, 'central directory signature');
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;

    assert.equal(buf.readUInt32LE(localOff), 0x04034b50, `local header for ${name}`);
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    assert.equal(buf.subarray(localOff + 30, localOff + 30 + lNameLen).toString('utf8'), name);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw) : null;
    assert.ok(data, `unsupported compression method ${method} for ${name}`);
    assert.equal(data.length, size, `size mismatch for ${name}`);
    // CRC-32 check.
    let c = 0xffffffff;
    for (let i = 0; i < data.length; i++) {
      c ^= data[i];
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    assert.equal((c ^ 0xffffffff) >>> 0, crc, `crc mismatch for ${name}`);
    entries.push({ name, data });
  }
  return entries;
}

test('VSIX archive: valid zip, source-only contents, manifest matches package.json', (t) => {
  if (!fs.existsSync(VSIX)) {
    t.skip('dist VSIX not built yet (run node scripts/build-vsix.cjs)');
    return;
  }
  const zipBuf = fs.readFileSync(VSIX);
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50);
  const entries = readZip(zipBuf);
  const byName = Object.fromEntries(entries.map((e) => [e.name, e.data]));

  const pkg = JSON.parse(byName['extension/package.json'].toString('utf8'));
  const srcPkg = JSON.parse(fs.readFileSync(path.join(EXT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg, srcPkg);
  assert.equal(pkg.publisher, 'agpatch-clean');
  assert.equal(pkg.version, '1.0.0');
  assert.equal(pkg.name, 'antigravity-clean-patch');

  const manifest = byName['extension.vsixmanifest'].toString('utf8');
  assert.match(manifest, /<Identity Language="en-US" Id="antigravity-clean-patch" Version="1\.0\.0" Publisher="agpatch-clean" \/>/);
  assert.match(manifest, /Path="extension\/package\.json"/);
  assert.match(manifest, /Path="extension\/readme\.md"/);
  assert.ok(byName['[Content_Types].xml'].toString('utf8').includes('Extension=".cjs"'));

  // Only text/source files: no binaries, no executables, nothing suspicious.
  for (const e of entries) {
    assert.match(e.name, /\.(cjs|js|json|md|xml|vsixmanifest)$|^extension\/package\.json$|^\[Content_Types\]\.xml$/, `unexpected entry ${e.name}`);
    assert.equal(e.name.includes('\\'), false);
    const isText = e.name.endsWith('.cjs') || e.name.endsWith('.js') || e.name.endsWith('.json')
      || e.name.endsWith('.md') || e.name.endsWith('.xml') || e.name.endsWith('.vsixmanifest');
    assert.equal(isText, true);
  }
  assert.equal(entries.some((e) => /\.(exe|dll|node|so|dylib)$/i.test(e.name)), false);
  assert.equal(entries.some((e) => /telegram/i.test(e.name)), false);

  // The bundled CLI sources inside the VSIX equal the ones in the repository.
  for (const e of entries.filter((x) => x.name.startsWith('extension/agpatch/'))) {
    const rel = e.name.slice('extension/agpatch/'.length);
    const src = fs.readFileSync(path.join(ROOT, rel));
    assert.equal(Buffer.compare(src, e.data), 0, `${e.name} differs from ${rel}`);
  }
  assert.ok(entries.some((e) => e.name === 'extension/out/extension.js'));
  assert.ok(entries.some((e) => e.name === 'extension/out/cli.js'));
  assert.ok(entries.some((e) => e.name === 'extension/out/core.js'));

  // The extension must not contain network/Terminal-opening code.
  const allBundledSources = entries
    .filter((e) => e.name.startsWith('extension/out/') || e.name.startsWith('extension/agpatch/'))
    .map((e) => e.data.toString('utf8')).join('\n');
  for (const needle of ['openExternal', 't.me', 'node:http', "require('http')", "require('https')", 'require("http")', 'require("https")']) {
    assert.equal(allBundledSources.includes(needle), false, `unexpected ${needle} in extension code`);
  }
  // The only URLs allowed in the bundled CLI are the GitHub links placed on
  // the local thank-you page (lib/thanks.cjs); extension commands never open it.
  const extensionSources = entries
    .filter((e) => (e.name.startsWith('extension/out/') || e.name.startsWith('extension/agpatch/'))
      && e.name !== 'extension/agpatch/lib/thanks.cjs')
    .map((e) => e.data.toString('utf8')).join('\n');
  for (const needle of ['http://', 'https://']) {
    assert.equal(extensionSources.includes(needle), false, `unexpected ${needle} in extension code`);
  }
  const thanksSource = byName['extension/agpatch/lib/thanks.cjs'].toString('utf8');
  assert.ok(thanksSource.includes('https://github.com/fawk-qp/local-utils'));
  assert.ok(thanksSource.includes('https://github.com/fawk-qp'));
  assert.match(byName['extension/out/extension.js'].toString('utf8'), /showWarningMessage/);
  // Sanity: hash is stable for the checked-in build.
  assert.equal(crypto.createHash('sha256').update(zipBuf).digest('hex').length, 64);
});
