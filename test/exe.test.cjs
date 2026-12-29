'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { makeTmpDir, parseJson } = require('./helpers/common.cjs');

const EXE = path.join(__dirname, '..', 'agpatch.exe');
const skip = process.platform === 'win32' && fs.existsSync(EXE)
  ? false
  : 'agpatch.exe is not built (run node scripts/build-exe.cjs on Windows)';

function runExe(args, opts = {}) {
  const res = spawnSync(EXE, args, {
    encoding: 'utf8',
    timeout: opts.timeout || 180000,
    windowsHide: true,
    cwd: opts.cwd,
    env: opts.env || process.env,
  });
  return {
    code: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error || null,
  };
}

test('exe: version, help and check exit codes work standalone', { skip }, () => {
  const ver = runExe(['--version']);
  assert.equal(ver.error, null);
  assert.equal(ver.code, 0);
  assert.match(ver.stdout, /agpatch-clean 1\.0\.0/);

  const help = runExe(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage:/);

  const missing = runExe(['--check', '--path', path.join(__dirname, 'no-such-file.exe'), '--quiet']);
  assert.equal(missing.code, 1);
});

test('exe: gemini check/patch/restore uses external Node.js for syntax check', { skip }, (t) => {
  const dir = makeTmpDir('agpatch-exe-gemini-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pkg = path.join(dir, 'node_modules', '@google', 'gemini-cli');
  fs.mkdirSync(path.join(pkg, 'bundle'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
    name: '@google/gemini-cli', version: '0.0.0-test', type: 'module',
  }));
  const stock = 'export function f(tier, ok) {\n  if (!ok) {\n    throwIneligibleOrProjectIdError(tier);\n  }\n  return { ok: true };\n}\n';
  const bundle = path.join(pkg, 'bundle', 'gemini.js');
  fs.writeFileSync(bundle, stock, 'utf8');

  // In the SEA exe process.execPath is agpatch.exe, so tests pass a real node.
  const env = { ...process.env, AGPATCH_NODE: process.execPath };

  const before = runExe(['gemini', '--check', '--path', pkg, '--json'], { env });
  assert.equal(before.code, 2);
  assert.equal(parseJson(before.stdout).status, 'stock');

  const patched = runExe(['gemini', '--path', pkg, '--project', 'test-project-123', '--quiet'], { env });
  assert.equal(patched.code, 0);
  assert.match(fs.readFileSync(bundle, 'utf8'), /gemini-cli-region-patch/);

  const after = runExe(['gemini', '--check', '--path', pkg, '--quiet'], { env });
  assert.equal(after.code, 0);

  const restored = runExe(['gemini', '--restore', '--path', pkg, '--quiet'], { env });
  assert.equal(restored.code, 0);
  assert.equal(fs.readFileSync(bundle, 'utf8'), stock);
});
