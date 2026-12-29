'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function findAppBundle(filePath) {
  let dir = path.dirname(path.resolve(filePath));
  for (let i = 0; i < 12; i++) {
    if (dir.toLowerCase().endsWith('.app')) {
      try {
        if (fs.statSync(dir).isDirectory()) return dir;
      } catch { /* keep walking */ }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function runCodesign(args) {
  const res = spawnSync('/usr/bin/codesign', args, { encoding: 'utf8', timeout: 90000 });
  if (res.error) return { ok: false, error: res.error.message };
  if (res.status !== 0) return { ok: false, error: (res.stderr || res.stdout || `codesign exit ${res.status}`).trim() };
  return { ok: true };
}

/**
 * Ad-hoc re-sign a modified binary (and its outer .app bundle, if any) on macOS.
 * A modified Mach-O with a stale signature is killed on launch by macOS.
 */
function resignMacTarget(filePath) {
  if (process.platform !== 'darwin') return { ok: true, skipped: true };
  const real = fs.realpathSync(filePath);
  let res = runCodesign(['--force', '--sign', '-', real]);
  if (!res.ok) return { ok: false, error: `codesign binary: ${res.error}` };

  const bundle = findAppBundle(real);
  if (bundle) {
    res = runCodesign(['--force', '--deep', '--sign', '-', bundle]);
    if (!res.ok) return { ok: false, error: `codesign bundle: ${res.error}` };
    // Quarantine would make Gatekeeper complain about the fresh ad-hoc signature.
    spawnSync('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', bundle], { stdio: 'ignore', timeout: 15000 });
  }
  return { ok: true, bundle };
}

module.exports = { resignMacTarget, findAppBundle };
