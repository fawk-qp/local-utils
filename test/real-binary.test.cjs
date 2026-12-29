'use strict';

/**
 * Optional end-to-end test against a real installed Antigravity build.
 *
 * It only READS an existing stock backup (`language_server.exe.*.orig`) from
 * the default install location and works on a temporary copy. If no stock
 * backup is present the test is skipped, so the suite stays fully portable.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { makeTmpDir } = require('./helpers/common.cjs');
const { analyzeBinary, patchTarget, restoreTarget, checkTarget } = require('../lib/binary-target.cjs');
const { listBackups } = require('../lib/fileops.cjs');

// SHA-256 of the stock and patched language_server.exe 2.43.1 (Windows x64).
const KNOWN_STOCK_SHA256 = '4983d9bda866057ad119e6635f268eeb1f0a6fa26d7155a703d3ca7b58152674';
const KNOWN_PATCHED_SHA256 = '91e8dca67fdca9d4b94b6fa57e7064682e0c2b88960788c7d9689948765483ee';

function defaultBinDir() {
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(local, 'Programs', 'antigravity', 'resources', 'bin');
  }
  if (process.platform === 'darwin') {
    return '/Applications/Antigravity.app/Contents/Resources/bin';
  }
  return '/usr/share/antigravity/resources/bin';
}

function findStockBackup() {
  const dir = process.env.AGPATCH_REAL_BIN_DIR || defaultBinDir();
  let names;
  try { names = fs.readdirSync(dir); } catch { return null; }
  const candidates = names
    .filter((n) => /^language_server(\.exe)?\.\d+-\d{8}-\d{6}(-\d+)?\.orig$/.test(n))
    .sort()
    .reverse();
  for (const name of candidates) {
    const full = path.join(dir, name);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size < 50 * 1024 * 1024) continue;
      return full;
    } catch { /* next */ }
  }
  return null;
}

test('real language_server: check, patch, verify, restore on a temporary copy', { timeout: 240000 }, async (t) => {
  const backup = findStockBackup();
  if (!backup) {
    t.skip('no installed Antigravity language_server stock backup found');
    return;
  }

  const stockStat = fs.statSync(backup);
  // A stock backup is the whole binary; the name carries its size. Trust the
  // file, not the name, and skip anything that is not a stock build.
  const stock = fs.readFileSync(backup);
  const stockAnalysis = analyzeBinary(stock, 'language_server');
  if (stockAnalysis.report.status !== 'stock') {
    t.skip(`${path.basename(backup)} is not a stock build of a known layout (${stockAnalysis.report.status})`);
    return;
  }

  const dir = makeTmpDir('agpatch-real-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'language_server.exe');
  fs.writeFileSync(file, stock);
  const past = new Date('2024-01-02T03:04:05Z');
  fs.utimesSync(file, past, past);

  const active = stockAnalysis.report.gates.filter((g) => g.status === 'stock');
  t.diagnostic(`format=${stockAnalysis.report.format} arch=${stockAnalysis.report.arch} size=${stock.length} active=${active.map((g) => g.id).join(',')}`);

  // 1. Check on the copy.
  const chk = checkTarget({ path: file, kind: 'language_server' });
  assert.equal(chk.report.status, 'stock');
  assert.ok(active.length >= 1);
  assert.ok(active.some((g) => g.id === 'personal-auth-valid'), 'required gate must be active');

  // 2. Patch the copy.
  const beforeSize = fs.statSync(file).size;
  const res = await patchTarget({ path: file, kind: 'language_server' });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.changed, true);
  assert.equal(res.status, 'patched');
  const patched = fs.readFileSync(file);
  assert.equal(patched.length, beforeSize);
  assert.ok(res.backup);
  assert.equal(path.basename(res.backup), `language_server.exe.${beforeSize}-20240102-030405.orig`);

  // 3. Exactly the analysed sites changed and nothing else.
  const writeSites = stockAnalysis.writeSites;
  const changed = [];
  for (let i = 0; i < stock.length; i++) if (stock[i] !== patched[i]) changed.push(i);
  const expected = [];
  for (const site of writeSites) {
    for (let k = 0; k < site.stock.length; k++) {
      if (site.stock[k] !== site.patched[k]) expected.push(site.offset + k);
    }
  }
  assert.deepEqual(changed, expected);

  // 4. If this is the well-known 2.43.1 Windows x64 build, the result must
  //    match the independently patched binary byte for byte.
  const stockHash = res.hashBefore;
  if (stockHash === KNOWN_STOCK_SHA256) {
    assert.equal(res.hashAfter, KNOWN_PATCHED_SHA256);
    assert.deepEqual(active.map((g) => g.id).sort(), ['personal-auth-valid', 'unified-login-off']);
    assert.equal(writeSites.length, 2);
  } else {
    t.diagnostic(`stock sha256 is ${stockHash}; skipping the 2.43.1 byte-exact hash comparison`);
  }

  // 5. Re-analysing the patched copy verifies every active gate.
  const patchedAnalysis = analyzeBinary(patched, 'language_server');
  assert.equal(patchedAnalysis.report.status, 'patched');
  assert.equal(patchedAnalysis.writeSites.length, 0);

  // 6. Patching again is a no-op.
  const backupsBefore = listBackups(file).length;
  const again = await patchTarget({ path: file, kind: 'language_server' });
  assert.equal(again.alreadyPatched, true);
  assert.equal(again.changed, false);
  assert.equal(listBackups(file).length, backupsBefore);

  // 7. Restore returns the exact original bytes.
  const restored = await restoreTarget({ path: file, kind: 'language_server' });
  assert.equal(restored.ok, true, restored.error);
  assert.equal(restored.restored, true);
  assert.equal(restored.changed, true);
  assert.equal(restored.hashAfter, stockHash);
  assert.equal(Buffer.compare(fs.readFileSync(file), stock), 0);
  assert.equal(checkTarget({ path: file, kind: 'language_server' }).report.status, 'stock');
  t.diagnostic(`stock mtime ${stockStat.mtime.toISOString()}`);
});
