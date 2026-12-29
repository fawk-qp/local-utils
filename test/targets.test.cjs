'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { makeTmpDir } = require('./helpers/common.cjs');
const {
  classifyKind, isTargetFileName, resolveExplicitPath, discoverTargets, walkTargets,
} = require('../lib/targets.cjs');

test('classifyKind and isTargetFileName', () => {
  assert.equal(classifyKind('/x/agy.exe'), 'agy');
  assert.equal(classifyKind('/x/agy'), 'agy');
  assert.equal(classifyKind('C:\\x\\language_server.exe'), 'language_server');
  assert.equal(classifyKind('/x/language_server_macos_arm64'), 'language_server');
  assert.equal(classifyKind('/x/anything-else.bin'), 'language_server');

  assert.equal(isTargetFileName('language_server.exe'), true);
  assert.equal(isTargetFileName('language_server'), true);
  assert.equal(isTargetFileName('agy.exe'), true);
  assert.equal(isTargetFileName('agy'), true);
  assert.equal(isTargetFileName('language_server_windows_x64.exe'), true);
  assert.equal(isTargetFileName('language_server_macos_arm64'), true);
  assert.equal(isTargetFileName('language_server.exe.123-20260101-000000.orig'), false);
  assert.equal(isTargetFileName('language_server_macos_arm64.orig'), false);
  assert.equal(isTargetFileName('language_server_linux_x64.bak'), false);
  assert.equal(isTargetFileName('notes.txt'), false);
  assert.equal(isTargetFileName('Antigravity.exe'), false);
});

test('resolveExplicitPath handles files, missing paths, app layouts and recursive discovery', (t) => {
  const dir = makeTmpDir('agpatch-targets-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const file = path.join(dir, 'language_server.exe');
  fs.writeFileSync(file, 'x');
  let res = resolveExplicitPath(file);
  assert.equal(res.targets.length, 1);
  assert.equal(res.targets[0].path, file);
  assert.equal(res.targets[0].kind, 'language_server');
  assert.equal(res.targets[0].explicit, true);
  assert.deepEqual(res.missing, []);

  res = resolveExplicitPath(path.join(dir, 'missing'));
  assert.equal(res.targets.length, 0);
  assert.equal(res.missing.length, 1);

  // Standard app directory layout.
  const app = path.join(dir, 'app');
  const appBin = path.join(app, 'resources', 'bin', 'language_server.exe');
  fs.mkdirSync(path.dirname(appBin), { recursive: true });
  fs.writeFileSync(appBin, 'x');
  res = resolveExplicitPath(app);
  assert.deepEqual(res.targets.map((x) => x.path), [appBin]);

  // Recursive layout used by extension-bundled platform binaries.
  const ext = path.join(dir, 'ext');
  const macBin = path.join(ext, 'bin', 'language_server_macos_arm64');
  fs.mkdirSync(path.dirname(macBin), { recursive: true });
  fs.writeFileSync(macBin, 'x');
  fs.writeFileSync(path.join(ext, 'bin', 'language_server.exe.123.orig'), 'x');
  fs.writeFileSync(path.join(ext, 'readme.md'), 'x');
  res = resolveExplicitPath(ext);
  assert.deepEqual(res.targets.map((x) => x.path), [macBin]);

  // agy binary.
  const agy = path.join(dir, 'agy.exe');
  fs.writeFileSync(agy, 'x');
  res = resolveExplicitPath(agy);
  assert.equal(res.targets[0].kind, 'agy');

  // Explicit discovery returns only requested paths and reports missing ones.
  const disc = discoverTargets([file, path.join(dir, 'nope')]);
  assert.equal(disc.explicit, true);
  assert.equal(disc.targets.length, 1);
  assert.equal(disc.targets[0].path, file);
  assert.equal(disc.missing.length, 1);
});

test('walkTargets skips noisy directories and obeys the depth limit', (t) => {
  const dir = makeTmpDir('agpatch-walk-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'bin', 'language_server.exe'), 'x');
  for (const skip of ['node_modules', '.git', 'Cache']) {
    fs.mkdirSync(path.join(dir, skip), { recursive: true });
    fs.writeFileSync(path.join(dir, skip, 'language_server.exe'), 'x');
  }
  fs.mkdirSync(path.join(dir, 'a', 'b', 'c', 'd', 'e', 'f', 'g'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'language_server.exe'), 'x');

  const found = walkTargets(dir, 5, 25);
  assert.deepEqual(found.map((p) => path.relative(dir, p)), [path.join('bin', 'language_server.exe')]);
});
