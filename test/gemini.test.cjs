'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { makeTmpDir, runCli, parseJson } = require('./helpers/common.cjs');
const {
  MARKER, CALL_SOURCE, geminiCheck, geminiPatch, geminiRestore, findGeminiPackage,
  validateProject, buildProjectExpression,
} = require('../lib/gemini.cjs');
const { listBackups } = require('../lib/fileops.cjs');

const STOCK_BUNDLE = `export function loadCodeAssist(tier, ok) {
  if (!ok) {
    throwIneligibleOrProjectIdError(tier);
  }
  return { ok: true };
}
`;

function countCalls(text) {
  const re = new RegExp(CALL_SOURCE, 'g');
  let n = 0;
  while (re.exec(text) !== null) n++;
  return n;
}

function makePackage(t, files = { 'bundle/gemini.js': STOCK_BUNDLE }, { type = 'module' } = {}) {
  const dir = makeTmpDir('agpatch-gemini-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pkg = path.join(dir, 'node_modules', '@google', 'gemini-cli');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({
    name: '@google/gemini-cli', version: '0.0.0-test', type,
  }, null, 2));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(pkg, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  return { dir, pkg, bundle: path.join(pkg, 'bundle'), file: path.join(pkg, 'bundle', 'gemini.js') };
}

test('gemini check: stock, unsupported, missing path', (t) => {
  const stock = makePackage(t);
  const res = geminiCheck({ path: stock.pkg });
  assert.equal(res.exitCode, 2);
  assert.equal(res.status, 'stock');
  assert.equal(res.ok, false);
  assert.equal(res.command, 'check');
  assert.equal(res.target, 'gemini');
  assert.equal(res.files.length, 1);
  assert.equal(res.files[0].path, stock.file);
  assert.equal(res.files[0].calls, 1);
  assert.equal(res.files[0].markers, 0);

  const other = makePackage(t, { 'bundle/other.js': 'export const x = 42;\n' });
  const unsupported = geminiCheck({ path: other.pkg });
  assert.equal(unsupported.exitCode, 3);
  assert.equal(unsupported.status, 'unsupported');
  assert.equal(unsupported.files.length, 0);

  const missing = geminiCheck({ path: path.join(stock.dir, 'does-not-exist') });
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.status, 'missing');
  assert.match(missing.error, /does not exist/);
});

test('gemini package discovery resolves package, bundle dir, parent and nested layouts', (t) => {
  const p = makePackage(t);
  assert.equal(findGeminiPackage({ path: p.pkg }).root, p.pkg);
  assert.equal(findGeminiPackage({ path: p.bundle }).root, p.pkg);
  assert.equal(findGeminiPackage({ path: p.dir }).root, p.pkg); // parent with node_modules/@google/gemini-cli
  assert.equal(findGeminiPackage({ path: path.join(p.dir, 'node_modules', '@google', 'gemini-cli') }).root, p.pkg);
  assert.equal(findGeminiPackage({ path: path.join(p.dir, 'nope') }).missing !== null, true);
  // Env override: GEMINI_CLI_PATCH_PATH
  const viaEnv = findGeminiPackage({}, { GEMINI_CLI_PATCH_PATH: p.pkg, PATH: '', APPDATA: '', LOCALAPPDATA: '', ProgramFiles: '' });
  assert.equal(viaEnv.root, p.pkg);
});

test('gemini patch: dry run, backup, marker, syntax verification, idempotency', (t) => {
  const p = makePackage(t);
  const original = fs.readFileSync(p.file, 'utf8');

  const dry = geminiPatch({ path: p.pkg, dryRun: true });
  assert.equal(dry.exitCode, 0);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.files[0].planned, true);
  assert.equal(dry.files[0].sitesToPatch, 1);
  assert.equal(fs.readFileSync(p.file, 'utf8'), original);
  assert.equal(listBackups(p.file).length, 0);

  const res = geminiPatch({ path: p.pkg });
  assert.equal(res.exitCode, 0);
  assert.equal(res.ok, true);
  assert.equal(res.changed, true);
  assert.equal(res.status, 'patched');
  assert.equal(res.sites, 1);
  assert.equal(res.files.length, 1);
  assert.equal(res.files[0].changed, true);
  assert.equal(res.files[0].sitesPatched, 1);
  assert.ok(res.files[0].backup);
  assert.equal(path.basename(res.files[0].backup).startsWith('gemini.js.'), true);
  assert.equal(path.basename(res.files[0].backup).endsWith('.orig'), true);
  assert.equal(fs.readFileSync(res.files[0].backup, 'utf8'), original);

  const patched = fs.readFileSync(p.file, 'utf8');
  assert.notEqual(patched, original);
  assert.equal(countCalls(patched), 0);
  assert.equal(patched.split(MARKER).length - 1, 1);
  assert.ok(patched.includes(`return { projectId: ${buildProjectExpression(null)}, userTier: "standard-tier", userTierName: "Standard", hasOnboardedPreviously: true }; ${MARKER}`));
  assert.ok(patched.includes('process.env["GEMINI_CLI_PATCH_PROJECT"]'));
  assert.ok(patched.includes('process.env["GOOGLE_CLOUD_PROJECT"]'));
  assert.ok(patched.includes('process.env["GOOGLE_CLOUD_PROJECT_ID"]'));
  assert.ok(patched.includes('|| "region-patch"'));

  // The bundle must still be valid ESM (package.json type=module).
  const syntax = spawnSync(process.execPath, ['--check', p.file], { encoding: 'utf8' });
  assert.equal(syntax.status, 0, syntax.stderr);

  const check = geminiCheck({ path: p.pkg });
  assert.equal(check.exitCode, 0);
  assert.equal(check.status, 'patched');
  assert.equal(check.ok, true);
  assert.equal(check.files[0].markers, 1);
  assert.equal(check.files[0].calls, 0);

  const backupsBefore = listBackups(p.file).length;
  const again = geminiPatch({ path: p.pkg });
  assert.equal(again.exitCode, 0);
  assert.equal(again.changed, false);
  assert.equal(again.alreadyPatched, true);
  assert.equal(fs.readFileSync(p.file, 'utf8'), patched);
  assert.equal(listBackups(p.file).length, backupsBefore);
});

test('gemini patch: --project is baked into the fallback expression', (t) => {
  const p = makePackage(t);
  const res = geminiPatch({ path: p.pkg, project: 'my-gcp-project-1' });
  assert.equal(res.exitCode, 0);
  assert.equal(res.project, 'my-gcp-project-1');
  const patched = fs.readFileSync(p.file, 'utf8');
  assert.ok(patched.includes('process.env["GOOGLE_CLOUD_PROJECT_ID"] || "my-gcp-project-1"'));
  assert.equal(buildProjectExpression('my-gcp-project-1').endsWith('"my-gcp-project-1"'), true);
  assert.equal(buildProjectExpression(null), 'process.env["GEMINI_CLI_PATCH_PROJECT"] || process.env["GOOGLE_CLOUD_PROJECT"] || process.env["GOOGLE_CLOUD_PROJECT_ID"] || "region-patch"');

  assert.equal(validateProject('my-project-123'), 'my-project-123');
  assert.equal(validateProject('abcdef'), 'abcdef');
  for (const bad of ['', 'abc', 'UpperCase-123', '1starts-with-digit', 'has_underscore', 'a'.repeat(40), 'trailing-']) {
    assert.equal(validateProject(bad), null, `should reject ${JSON.stringify(bad)}`);
  }
});

test('gemini restore: back to exact stock, idempotent, refuses missing/invalid backups', (t) => {
  const p = makePackage(t);
  const original = fs.readFileSync(p.file, 'utf8');
  geminiPatch({ path: p.pkg });
  assert.equal(geminiCheck({ path: p.pkg }).status, 'patched');

  const dry = geminiRestore({ path: p.pkg, dryRun: true });
  assert.equal(dry.exitCode, 0);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.files[0].planned, true);
  assert.equal(geminiCheck({ path: p.pkg }).status, 'patched');

  const res = geminiRestore({ path: p.pkg });
  assert.equal(res.exitCode, 0);
  assert.equal(res.ok, true);
  assert.equal(res.changed, true);
  assert.equal(res.status, 'stock');
  assert.equal(fs.readFileSync(p.file, 'utf8'), original);
  assert.equal(countCalls(original), 1);
  assert.equal(geminiCheck({ path: p.pkg }).exitCode, 2);

  const noop = geminiRestore({ path: p.pkg });
  assert.equal(noop.exitCode, 0);
  assert.equal(noop.changed, false);
  assert.equal(noop.alreadyStock, true);

  // Restore without any backup must fail and leave the patched bytes intact.
  const p2 = makePackage(t);
  geminiPatch({ path: p2.pkg });
  for (const b of listBackups(p2.file)) fs.rmSync(b.path);
  const patchedBytes = fs.readFileSync(p2.file, 'utf8');
  const missing = geminiRestore({ path: p2.pkg });
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /no \.orig backup found/);
  assert.equal(fs.readFileSync(p2.file, 'utf8'), patchedBytes);
});

test('gemini restore skips newer non-stock backups and uses an older valid stock backup', (t) => {
  const p = makePackage(t);
  const original = fs.readFileSync(p.file, 'utf8');
  geminiPatch({ path: p.pkg });
  const patched = fs.readFileSync(p.file, 'utf8');
  for (const b of listBackups(p.file)) fs.rmSync(b.path);

  const oldStock = `${p.file}.${Buffer.byteLength(original)}-20200101-000000.orig`;
  fs.writeFileSync(oldStock, original, 'utf8');
  const past = new Date('2020-01-01T00:00:00Z');
  fs.utimesSync(oldStock, past, past);

  const newerPatched = `${p.file}.${Buffer.byteLength(patched)}-20990101-000000.orig`;
  fs.writeFileSync(newerPatched, patched, 'utf8');

  const res = geminiRestore({ path: p.pkg });
  assert.equal(res.exitCode, 0);
  assert.equal(res.changed, true);
  assert.equal(res.files[0].backup, oldStock);
  assert.equal(fs.readFileSync(p.file, 'utf8'), original);

  // Only a patched backup present -> rejected, nothing restored.
  const p2 = makePackage(t);
  geminiPatch({ path: p2.pkg });
  const patched2 = fs.readFileSync(p2.file, 'utf8');
  for (const b of listBackups(p2.file)) fs.rmSync(b.path);
  fs.writeFileSync(`${p2.file}.${Buffer.byteLength(patched2)}-20990101-000000.orig`, patched2, 'utf8');
  const bad = geminiRestore({ path: p2.pkg });
  assert.equal(bad.exitCode, 1);
  assert.match(bad.error, /no valid stock backup/);
  assert.equal(fs.readFileSync(p2.file, 'utf8'), patched2);
});

test('gemini patch: syntax error leaves the target untouched and no temp files behind', (t) => {
  const broken = 'export function f(tier { throwIneligibleOrProjectIdError(tier); }\n';
  const p = makePackage(t, { 'bundle/gemini.js': broken });
  const before = fs.readFileSync(p.file);
  const res = geminiPatch({ path: p.pkg });
  assert.equal(res.exitCode, 1);
  assert.equal(res.ok, false);
  assert.match(res.error, /syntax check failed/);
  assert.equal(res.changed, false);
  assert.equal(fs.readFileSync(p.file).equals(before), true);
  const names = fs.readdirSync(p.bundle);
  assert.equal(names.some((n) => n.includes('agpatch-clean') && n.includes('.tmp')), false, `leftover temp: ${names.join(', ')}`);
});

test('gemini works for .mjs bundles and multiple files with mixed patch state', (t) => {
  const alreadyPatched = `export function g() { return { projectId: "x" }; ${MARKER} }\n`;
  const p = makePackage(t, {
    'bundle/a.mjs': 'export function a() {\n  throwIneligibleOrProjectIdError(tier);\n}\n',
    'bundle/b.mjs': alreadyPatched,
    'bundle/c.js': 'export const unrelated = 1;\n',
  });
  const before = geminiCheck({ path: p.pkg });
  assert.equal(before.exitCode, 2);
  assert.equal(before.files.length, 2);
  assert.equal(before.files.find((f) => f.path.endsWith('a.mjs')).status, 'stock');
  assert.equal(before.files.find((f) => f.path.endsWith('b.mjs')).status, 'patched');

  const res = geminiPatch({ path: p.pkg });
  assert.equal(res.exitCode, 0);
  assert.equal(res.changed, true);
  assert.equal(res.sites, 1);
  assert.equal(res.files.filter((f) => f.changed).length, 1);
  assert.equal(fs.readFileSync(path.join(p.bundle, 'b.mjs'), 'utf8'), alreadyPatched);
  assert.equal(fs.readFileSync(path.join(p.bundle, 'c.js'), 'utf8'), 'export const unrelated = 1;\n');

  const after = geminiCheck({ path: p.pkg });
  assert.equal(after.exitCode, 0);
  assert.equal(after.status, 'patched');
  assert.equal(after.files.length, 2);

  // a.mjs has a valid backup and is restored; b.mjs was patched by someone
  // else and has no backup, so restore reports a partial failure (exit 1)
  // and leaves b.mjs untouched.
  const restored = geminiRestore({ path: p.pkg });
  assert.equal(restored.exitCode, 1);
  assert.equal(restored.status, 'partial');
  assert.equal(restored.changed, true);
  assert.match(restored.error, /b\.mjs.*no \.orig backup/);
  const aBack = fs.readFileSync(path.join(p.bundle, 'a.mjs'), 'utf8');
  assert.ok(aBack.includes('throwIneligibleOrProjectIdError(tier);'));
  assert.equal(aBack.includes(MARKER), false);
  assert.equal(fs.readFileSync(path.join(p.bundle, 'b.mjs'), 'utf8'), alreadyPatched);
});

test('gemini CLI integration: check, patch, restore, JSON and exit codes', (t) => {
  const p = makePackage(t);

  let r = runCli(['gemini', '--check', '--path', p.pkg, '--json']);
  assert.equal(r.code, 2, r.stderr);
  let j = parseJson(r.stdout);
  assert.equal(j.command, 'check');
  assert.equal(j.target, 'gemini');
  assert.equal(j.status, 'stock');
  assert.equal(j.exitCode, 2);
  assert.equal(j.version, '1.0.0');

  r = runCli(['gemini', '--check', p.pkg, '--json']); // positional path
  assert.equal(r.code, 2);
  assert.equal(parseJson(r.stdout).packageRoot, p.pkg);

  r = runCli(['gemini', '--path', p.pkg, '--dry-run', '--json']);
  assert.equal(r.code, 0, r.stderr);
  j = parseJson(r.stdout);
  assert.equal(j.dryRun, true);
  assert.equal(j.changed, undefined);

  r = runCli(['gemini', '--path', p.pkg]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /patched/);
  assert.match(r.stdout, /Fallback project/);
  assert.match(r.stdout, /Done: 1 site\(s\) in 1 file\(s\)\./);

  r = runCli(['gemini', '--check', '--path', p.pkg, '--json']);
  assert.equal(r.code, 0);
  assert.equal(parseJson(r.stdout).status, 'patched');

  r = runCli(['gemini', '--restore', '--path', p.pkg, '--json']);
  assert.equal(r.code, 0, r.stderr);
  j = parseJson(r.stdout);
  assert.equal(j.status, 'stock');
  assert.equal(j.changed, true);
  assert.match(j.files[0].backup, /\.orig$/);

  r = runCli(['gemini', '--check', '--path', p.pkg, '--json']);
  assert.equal(r.code, 2);

  // Already patched and already stock are successful no-ops.
  r = runCli(['gemini', '--path', p.pkg, '--json']);
  assert.equal(r.code, 0);
  r = runCli(['gemini', '--path', p.pkg, '--json']);
  assert.equal(r.code, 0);
  j = parseJson(r.stdout);
  assert.equal(j.alreadyPatched, true);
  assert.equal(j.changed, false);
  r = runCli(['gemini', '--restore', '--path', p.pkg, '--json']);
  assert.equal(r.code, 0, r.stderr);
  j = parseJson(r.stdout);
  assert.equal(j.changed, true);
  assert.equal(j.status, 'stock');
  r = runCli(['gemini', '--restore', '--path', p.pkg, '--json']);
  assert.equal(r.code, 0, r.stderr);
  j = parseJson(r.stdout);
  assert.equal(j.alreadyStock, true);
  assert.equal(j.changed, false);

  // Unsupported package -> 3, missing path -> 1.
  const other = makePackage(t, { 'bundle/x.js': 'export const x = 1;\n' });
  r = runCli(['gemini', '--check', '--path', other.pkg, '--json']);
  assert.equal(r.code, 3);
  assert.equal(parseJson(r.stdout).status, 'unsupported');
  r = runCli(['gemini', '--check', '--path', path.join(p.dir, 'nope'), '--json']);
  assert.equal(r.code, 1);
  assert.equal(parseJson(r.stdout).status, 'missing');

  // --project is validated and baked in.
  const p3 = makePackage(t);
  r = runCli(['gemini', '--path', p3.pkg, '--project', 'Bad_ID']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /project ID/);
  r = runCli(['gemini', '--path', p3.pkg, '--project', 'my-project-123', '--json']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(parseJson(r.stdout).project, 'my-project-123');
  assert.ok(fs.readFileSync(p3.file, 'utf8').includes('|| "my-project-123"'));
});

test('gemini CLI: gemini-only and binary-only options are rejected', (t) => {
  const p = makePackage(t);
  let r = runCli(['gemini', '--stop', '--path', p.pkg]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /only for Antigravity\/agy/);
  r = runCli(['gemini', '--launch', '--path', p.pkg]);
  assert.equal(r.code, 1);
  r = runCli(['gemini', '--no-resign', '--path', p.pkg]);
  assert.equal(r.code, 1);
  r = runCli(['--project', 'my-project-123', '--check']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /only for "agpatch gemini"/);
  r = runCli(['gemini', '--help']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Gemini CLI region-check patch/);
  assert.match(r.stdout, /agpatch gemini --restore/);
});
