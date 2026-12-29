'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const { buildGoBinary } = require('./helpers/synthetic.cjs');
const { makeTmpDir, runCli, body, parseJson } = require('./helpers/common.cjs');
const { listBackups, sha256 } = require('../lib/fileops.cjs');
const { matchesKind } = require('../lib/processes.cjs');

function lsStock() {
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

function lsUnsupported() {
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

function setup(t, name = 'language_server.exe', data = lsStock()) {
  const dir = makeTmpDir('agpatch-cli-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, name);
  fs.writeFileSync(file, data);
  return { dir, file, stock: data };
}

test('CLI basics: version, help, parse errors', () => {
  let r = runCli(['--version']);
  assert.equal(r.code, 0);
  assert.equal(r.stdout.trim(), 'agpatch-clean 1.0.0');

  r = runCli(['--help']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /agpatch-clean 1\.0\.0 - Antigravity \/ agy region-check patcher/);
  assert.match(r.stdout, /--no-telegram/);
  assert.match(r.stdout, /no Telegram integration/);
  assert.match(r.stdout, /--auto/);
  assert.match(r.stdout, /--no-browser/);
  assert.match(r.stdout, /Exit codes:/);

  r = runCli(['help', 'gemini']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Gemini CLI region-check patch/);
  assert.match(r.stdout, /agpatch gemini/);

  const bad = [
    [['--check', '--restore'], /cannot be used together/],
    [['--bogus'], /unknown option: --bogus/],
    [['--path'], /--path requires a value/],
    [['--path', ''], /--path requires a non-empty value/],
    [['--wait-timeout', '0'], /positive integer/],
    [['--wait-timeout', 'abc'], /positive integer/],
    [['--wait-for'], /--wait-for requires/],
    [['--project', 'my-project-123'], /only for "agpatch gemini"/],
    [['unexpected-positional'], /unexpected argument/],
    [['gemini', '--path', 'a', '--path', 'b'], /single --path/],
    [['gemini', '--check', '--restore'], /cannot be used together/],
    [['gemini', 'pos', '--path', 'x'], /either positionally or with --path/],
  ];
  for (const [args, re] of bad) {
    r = runCli(args);
    assert.equal(r.code, 1, `args ${args.join(' ')}`);
    assert.match(r.stderr, re, `args ${args.join(' ')}: ${r.stderr}`);
  }
});

test('CLI check: exit codes 0/2/3/1 and JSON shape', (t) => {
  const { dir, file } = setup(t);

  // Stock -> 2
  let r = runCli(['--check', '--path', file, '--json']);
  assert.equal(r.code, 2);
  let j = parseJson(r.stdout);
  assert.equal(j.command, 'check');
  assert.equal(j.ok, false);
  assert.equal(j.status, 'stock');
  assert.equal(j.exitCode, 2);
  assert.equal(j.version, '1.0.0');
  assert.equal(j.targets.length, 1);
  assert.equal(j.targets[0].status, 'stock');
  assert.equal(j.targets[0].kind, 'language_server');
  assert.equal(j.targets[0].format, 'PE');
  assert.equal(j.targets[0].arch, 'x64');
  assert.equal(j.targets[0].sha256, sha256(fs.readFileSync(file)));

  // Human output
  r = runCli(['--check', '--path', file]);
  assert.equal(r.code, 2);
  assert.match(r.stdout, /stock\s+.*language_server\.exe/);
  assert.match(r.stdout, /authclient\.unifiedLoginEnabled -> false/);
  assert.match(r.stdout, /PersonalAuthValidator\.Validate: hasValidAuth = true/);
  assert.match(r.stdout, /Stock: the patch is available/);

  // Unsupported -> 3
  const u = setup(t, 'language_server.exe', lsUnsupported());
  r = runCli(['--check', '--path', u.file, '--json']);
  assert.equal(r.code, 3);
  j = parseJson(r.stdout);
  assert.equal(j.status, 'unsupported');
  assert.equal(j.ok, false);
  assert.match(j.targets[0].detail, /personal-auth-valid/);

  // Not a binary -> 3
  const g = setup(t, 'garbage.bin', Buffer.from('definitely not a PE/ELF/Mach-O file'));
  r = runCli(['--check', '--path', g.file, '--json']);
  assert.equal(r.code, 3);
  assert.equal(parseJson(r.stdout).targets[0].detail, 'not a PE, ELF or 64-bit Mach-O binary');

  // Missing explicit path -> 1
  r = runCli(['--check', '--path', path.join(dir, 'missing.exe'), '--json']);
  assert.equal(r.code, 1);
  j = parseJson(r.stdout);
  assert.equal(j.status, 'missing');
  assert.equal(j.targets[0].status, 'missing');

  // Quiet check on stock prints nothing but keeps the exit code.
  r = runCli(['--check', '--path', file, '--quiet']);
  assert.equal(r.code, 2);
  assert.equal(r.stdout, '');
});

test('CLI patch / check / restore lifecycle with backups and dry runs', (t) => {
  const { file, stock } = setup(t);

  // Dry run writes nothing.
  let r = runCli(['--dry-run', '--path', file, '--json']);
  assert.equal(r.code, 0, r.stderr);
  let j = parseJson(r.stdout);
  assert.equal(j.dryRun, true);
  assert.equal(j.status, 'dry-run');
  assert.equal(j.targets[0].planned, true);
  assert.equal(j.targets[0].status, 'stock');
  assert.equal(fs.readFileSync(file).equals(stock), true);
  assert.equal(listBackups(file).length, 0);

  // Human dry run.
  r = runCli(['--dry-run', '--path', file]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /would patch/);
  assert.match(r.stdout, /Dry run: no files were modified/);

  // Patch.
  r = runCli(['--path', file, '--json']);
  assert.equal(r.code, 0, r.stderr);
  j = parseJson(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.status, 'patched');
  assert.equal(j.targets[0].changed, true);
  assert.equal(j.targets[0].status, 'patched');
  assert.equal(j.targets[0].hashBefore, sha256(stock));
  assert.equal(j.targets[0].hashAfter, sha256(fs.readFileSync(file)));
  assert.notEqual(j.targets[0].hashBefore, j.targets[0].hashAfter);
  assert.ok(j.targets[0].backup);
  assert.equal(fs.readFileSync(j.targets[0].backup).equals(stock), true);
  const patched = fs.readFileSync(file);
  assert.notEqual(patched.equals(stock), true);

  // Check now succeeds and reports all active gates patched.
  r = runCli(['--check', '--path', file, '--json']);
  assert.equal(r.code, 0);
  j = parseJson(r.stdout);
  assert.equal(j.status, 'patched');
  assert.equal(j.ok, true);
  for (const g of j.targets[0].gates) {
    if (g.status !== 'absent') assert.equal(g.status, 'patched', g.id);
  }

  // Patch again: idempotent, no new backup.
  r = runCli(['--path', file, '--json']);
  assert.equal(r.code, 0);
  j = parseJson(r.stdout);
  assert.equal(j.targets[0].alreadyPatched, true);
  assert.equal(j.targets[0].changed, false);
  assert.equal(listBackups(file).length, 1);

  // Human "already patched".
  r = runCli(['--path', file]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /already patched, nothing to do/);

  // Restore dry run.
  r = runCli(['--restore', '--dry-run', '--path', file, '--json']);
  assert.equal(r.code, 0, r.stderr);
  j = parseJson(r.stdout);
  assert.equal(j.dryRun, true);
  assert.equal(j.targets[0].planned, true);
  assert.equal(fs.readFileSync(file).equals(patched), true);

  // Restore.
  r = runCli(['--restore', '--path', file, '--json']);
  assert.equal(r.code, 0, r.stderr);
  j = parseJson(r.stdout);
  assert.equal(j.status, 'stock');
  assert.equal(j.targets[0].restored, true);
  assert.equal(j.targets[0].changed, true);
  assert.equal(fs.readFileSync(file).equals(stock), true);

  // Check stock again, then restore no-op.
  r = runCli(['--check', '--path', file, '--json']);
  assert.equal(r.code, 2);
  r = runCli(['--restore', '--path', file, '--json']);
  assert.equal(r.code, 0);
  j = parseJson(r.stdout);
  assert.equal(j.targets[0].alreadyStock, true);
  assert.equal(j.targets[0].changed, false);

  // Human restore lifecycle.
  r = runCli(['--path', file]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /patched\s+/);
  assert.match(r.stdout, /Done: 1 patched, 0 already patched, 0 failed\./);
  r = runCli(['--restore', '--path', file]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /restored\s+/);
  assert.match(r.stdout, /Done: 1 restored, 0 already stock, 0 failed\./);
});

test('CLI --no-backup and missing backup restore failure', (t) => {
  const { file } = setup(t);
  let r = runCli(['--path', file, '--no-backup', '--json']);
  assert.equal(r.code, 0, r.stderr);
  let j = parseJson(r.stdout);
  assert.equal(j.targets[0].changed, true);
  assert.equal(j.targets[0].backup, null);
  assert.equal(listBackups(file).length, 0);

  r = runCli(['--restore', '--path', file, '--json']);
  assert.equal(r.code, 1);
  j = parseJson(r.stdout);
  assert.equal(j.ok, false);
  assert.match(j.targets[0].error, /no \.orig backup found/);
});

test('CLI refuses to patch unsupported builds and to restore unrecognised ones', (t) => {
  const u = setup(t, 'language_server.exe', lsUnsupported());
  let r = runCli(['--path', u.file, '--json']);
  assert.equal(r.code, 3);
  let j = parseJson(r.stdout);
  assert.equal(j.ok, false);
  assert.equal(j.targets[0].changed, false);
  assert.equal(fs.readFileSync(u.file).equals(u.stock), true);
  assert.equal(listBackups(u.file).length, 0);

  const g = setup(t, 'garbage.bin', Buffer.from('nope'));
  r = runCli(['--restore', '--path', g.file, '--json']);
  assert.equal(r.code, 3);
  j = parseJson(r.stdout);
  assert.match(j.targets[0].error, /refusing to restore/);
  assert.equal(fs.readFileSync(g.file, 'utf8'), 'nope');
});

test('CLI restore --dry-run reports unsupported builds and missing backups', (t) => {
  const g = setup(t, 'garbage.bin', Buffer.from('nope'));
  let r = runCli(['--restore', '--dry-run', '--path', g.file, '--json']);
  assert.equal(r.code, 3, r.stderr);
  let j = parseJson(r.stdout);
  assert.equal(j.ok, false);
  assert.equal(j.dryRun, true);
  assert.equal(j.status, 'unsupported');
  assert.equal(j.targets[0].planned, false);

  const s = setup(t);
  r = runCli(['--path', s.file, '--no-backup', '--json']);
  assert.equal(r.code, 0, r.stderr);
  r = runCli(['--restore', '--dry-run', '--path', s.file, '--json']);
  assert.equal(r.code, 1);
  j = parseJson(r.stdout);
  assert.equal(j.ok, false);
  assert.equal(j.status, 'error');
  assert.equal(j.targets[0].planned, false);
  assert.equal(fs.readFileSync(s.file).equals(s.stock), false); // still patched
});

test('CLI accepts a directory or an arbitrarily named binary via --path', (t) => {
  const dir = makeTmpDir('agpatch-cli-dir-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binFile = path.join(dir, 'resources', 'bin', 'language_server.exe');
  fs.mkdirSync(path.dirname(binFile), { recursive: true });
  const stock = lsStock();
  fs.writeFileSync(binFile, stock);

  let r = runCli(['--check', '--path', dir, '--json']);
  assert.equal(r.code, 2);
  let j = parseJson(r.stdout);
  assert.equal(j.targets.length, 1);
  assert.equal(j.targets[0].path, path.resolve(binFile));

  // Patch via directory path.
  r = runCli(['--path', dir, '--json']);
  assert.equal(r.code, 0, r.stderr);
  j = parseJson(r.stdout);
  assert.equal(j.targets[0].changed, true);

  // Binary under an arbitrary name is treated as language_server.
  const custom = path.join(dir, 'custom-name.bin');
  fs.copyFileSync(binFile, custom);
  // It is already patched; copy stock instead to make it stock.
  fs.writeFileSync(custom, stock);
  r = runCli(['--check', '--path', custom, '--json']);
  assert.equal(r.code, 2);
  j = parseJson(r.stdout);
  assert.equal(j.targets[0].kind, 'language_server');
  assert.equal(j.targets[0].status, 'stock');
});

test('CLI compatibility flags are accepted as no-ops', (t) => {
  const { file } = setup(t);
  const r = runCli(['--check', '--path', file, '--no-telegram', '--no-stop', '--no-launch', '--json']);
  assert.equal(r.code, 2, r.stderr);
  assert.equal(parseJson(r.stdout).status, 'stock');
});

test('CLI --wait-for waits for a process and times out cleanly', async (t) => {
  const { file, stock } = setup(t);

  // A non-existent PID/name returns immediately and patching proceeds.
  let r = runCli(['--wait-for', '999999', '--dry-run', '--path', file, '--json']);
  assert.equal(r.code, 0, r.stderr);
  r = runCli(['--wait-for', 'definitely-not-a-real-process-xyz', '--dry-run', '--path', file, '--json']);
  assert.equal(r.code, 0, r.stderr);

  // A live process that does not exit before the timeout produces a clean error.
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', windowsHide: true });
  t.after(() => { try { child.kill(); } catch { /* ignore */ } });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const started = Date.now();
  r = runCli(['--wait-for', String(child.pid), '--wait-timeout', '1', '--path', file, '--json']);
  const elapsed = Date.now() - started;
  assert.equal(r.code, 1, `expected timeout, got ${r.code} ${r.stdout} ${r.stderr}`);
  const j = parseJson(r.stdout);
  assert.equal(j.ok, false);
  assert.match(j.error, /timed out waiting for PID/);
  assert.ok(elapsed >= 900, `should have waited about a second, waited ${elapsed} ms`);
  assert.equal(fs.readFileSync(file).equals(stock), true);
});

test('process name matching covers Antigravity and agy executables', () => {
  assert.equal(matchesKind('language_server.exe', 'language_server'), true);
  assert.equal(matchesKind('Language_Server', 'language_server'), true);
  assert.equal(matchesKind('antigravity.exe', 'language_server'), true);
  assert.equal(matchesKind('Antigravity IDE.exe', 'language_server'), true);
  assert.equal(matchesKind('agy.exe', 'agy'), true);
  assert.equal(matchesKind('agy', 'agy'), true);
  assert.equal(matchesKind('agy.exe', 'language_server'), false);
  assert.equal(matchesKind('notepad.exe', 'language_server'), false);
  assert.equal(matchesKind('explorer.exe', 'agy'), false);
});
