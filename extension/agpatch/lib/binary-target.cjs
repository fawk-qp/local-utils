'use strict';

const fs = require('fs');
const path = require('path');
const { parseContainer, GoSymbols } = require('./go-symbols.cjs');
const { gatesForKind, applySitesToBuffer } = require('./gates.cjs');
const {
  sha256, createBackup, listBackups, atomicWriteFile, waitForUnlocked,
} = require('./fileops.cjs');
const { resignMacTarget } = require('./signing.cjs');

function publicGates(gates) {
  return gates.map((g) => ({
    id: g.id,
    title: g.title,
    severity: g.severity,
    status: g.status,
    ...(g.detail ? { detail: g.detail } : {}),
    sites: (g.sites || []).map((s) => ({
      offset: s.offset,
      length: s.patched ? s.patched.length : s.length,
      state: s.kind === 1 ? 'patched' : 'stock',
    })),
  }));
}

/**
 * Analyse a binary buffer without modifying it.
 * Returns { report, writeSites } where writeSites are ready for applySitesToBuffer.
 */
function analyzeBinary(buf, kind = 'language_server') {
  const base = {
    status: 'unsupported',
    kind,
    format: null,
    arch: null,
    gates: [],
    detail: null,
  };
  const container = parseContainer(buf);
  if (!container) {
    return {
      report: { ...base, detail: 'not a PE, ELF or 64-bit Mach-O binary' },
      writeSites: [],
    };
  }
  const syms = new GoSymbols(buf, container);
  if (!syms.ok) {
    return {
      report: {
        ...base,
        format: container.format,
        arch: container.arch,
        detail: 'Go symbol table (pclntab) not found or not recognised',
      },
      writeSites: [],
    };
  }

  const gates = [];
  for (const def of gatesForKind(kind)) {
    let res;
    try {
      res = def.analyze({ buf, syms, arch: container.arch, kind });
    } catch (err) {
      res = {
        id: def.id, title: def.title, severity: def.severity,
        status: 'unsupported', detail: `analyser error: ${err.message}`, sites: [],
      };
    }
    // Optional / best-effort gates must never block patching.
    if ((res.severity === 'optional' || res.severity === 'best-effort') && res.status === 'unsupported') {
      res = { ...res, status: 'skipped' };
    }
    gates.push(res);
  }

  const blocking = gates.filter((g) =>
    g.status === 'unsupported' && (g.severity === 'required' || g.severity === 'present-required'));
  const active = gates.filter((g) => g.status === 'stock' || g.status === 'patched');
  const required = gates.find((g) => g.severity === 'required');

  let status;
  let detail = null;
  if (blocking.length > 0) {
    status = 'unsupported';
    detail = blocking.map((g) => `${g.id}: ${g.detail || 'unsupported'}`).join('; ');
  } else if (!required || (required.status !== 'stock' && required.status !== 'patched')) {
    status = 'unsupported';
    detail = 'required PersonalAuthValidator gate is not available';
  } else if (active.length === 0) {
    status = 'unsupported';
    detail = 'no known patch sites found';
  } else if (active.every((g) => g.status === 'patched')) {
    status = 'patched';
  } else if (active.every((g) => g.status === 'stock')) {
    status = 'stock';
  } else {
    status = 'partial';
    detail = 'some gates are patched and some are stock (partial patch)';
  }

  // Stock and partially patched images can both be completed: only the
  // remaining stock sites are written, already-patched sites are left alone.
  const writeSites = (status === 'stock' || status === 'partial')
    ? active.filter((g) => g.status === 'stock').flatMap((g) => g.sites)
    : [];
  return {
    report: {
      ...base,
      status,
      format: container.format,
      arch: container.arch,
      detail,
      gates: publicGates(gates),
    },
    writeSites,
  };
}

function readFileChecked(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error(`not a regular file: ${file}`);
  if (stat.size > 2 * 1024 * 1024 * 1024) throw new Error('file is larger than 2 GiB');
  return { stat, buf: fs.readFileSync(file) };
}

function targetInfo(target, buf, stat) {
  return {
    kind: target.kind,
    path: path.resolve(target.path),
    size: stat.size,
    mtime: stat.mtime.toISOString(),
    sha256: sha256(buf),
  };
}

function makeReport(target, buf, stat, analysis) {
  return { ...targetInfo(target, buf, stat), ...analysis.report };
}

/** Check one target file. */
function checkTarget(target) {
  const { stat, buf } = readFileChecked(target.path);
  const analysis = analyzeBinary(buf, target.kind);
  return { report: makeReport(target, buf, stat, analysis), exitCode: 0 };
}

function friendlyWriteError(err) {
  if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES')) {
    return `${err.message} (close Antigravity/language_server or run with --stop, and check file permissions)`;
  }
  return err ? err.message : String(err);
}

/**
 * Patch one stock target. Caller is responsible for stopping processes first
 * when options.stop was requested.
 */
async function patchTarget(target, options = {}) {
  const { backup = true, dryRun = false, noResign = false, log = () => {} } = options;
  const file = path.resolve(target.path);
  const { stat, buf } = readFileChecked(file);
  const hashBefore = sha256(buf);
  const analysis = analyzeBinary(buf, target.kind);
  const info = {
    ...targetInfo(target, buf, stat),
    gates: analysis.report.gates,
    format: analysis.report.format,
    arch: analysis.report.arch,
  };

  if (analysis.report.status === 'patched') {
    return {
      ok: true, changed: false, status: 'patched', alreadyPatched: true,
      exitCode: 0, backup: null, hashBefore, hashAfter: hashBefore, report: { ...info, status: 'patched' },
    };
  }
  if (analysis.report.status !== 'stock' && analysis.report.status !== 'partial') {
    return {
      ok: false, changed: false, status: analysis.report.status,
      exitCode: analysis.report.status === 'unsupported' ? 3 : 1,
      error: analysis.report.detail || `target is ${analysis.report.status}`,
      report: { ...info, status: analysis.report.status, detail: analysis.report.detail },
    };
  }
  const previousStatus = analysis.report.status;

  if (dryRun) {
    return {
      ok: true, changed: false, dryRun: true, wouldPatch: true, status: previousStatus,
      exitCode: 0, backup: null, hashBefore, hashAfter: hashBefore,
      report: { ...info, status: previousStatus },
    };
  }

  const unlocked = await waitForUnlocked(file, 3000);
  if (!unlocked) {
    return {
      ok: false, changed: false, status: previousStatus, exitCode: 1, code: 'FILE_LOCKED',
      error: 'file is locked by a running process; close Antigravity or pass --stop',
      report: { ...info, status: previousStatus },
    };
  }

  // Build and verify the patched image in memory before touching the disk.
  let patchedBuf;
  try {
    patchedBuf = applySitesToBuffer(buf, analysis.writeSites);
  } catch (err) {
    return { ok: false, changed: false, status: 'unsupported', exitCode: 3, error: err.message, report: info };
  }
  const verifyBeforeWrite = analyzeBinary(patchedBuf, target.kind);
  if (verifyBeforeWrite.report.status !== 'patched') {
    return {
      ok: false, changed: false, status: 'unsupported', exitCode: 3,
      error: `in-memory verification failed: ${verifyBeforeWrite.report.detail || verifyBeforeWrite.report.status}`,
      report: info,
    };
  }

  let backupInfo = null;
  if (backup) {
    try {
      backupInfo = createBackup(file, buf, stat);
      log(backupInfo.created ? `backup created: ${backupInfo.path}` : `backup already exists: ${backupInfo.path}`);
    } catch (err) {
      return {
        ok: false, changed: false, status: 'stock', exitCode: 1,
        error: `could not create backup: ${friendlyWriteError(err)}`, report: info,
      };
    }
  }

  try {
    atomicWriteFile(file, patchedBuf, stat.mode & 0o777);
  } catch (err) {
    return {
      ok: false, changed: false, status: 'stock', exitCode: 1,
      error: `write failed: ${friendlyWriteError(err)}`, backup: backupInfo ? backupInfo.path : null, report: info,
    };
  }

  // Re-read from disk and verify that the exact expected patch is present.
  let after;
  try {
    after = readFileChecked(file);
    const check = analyzeBinary(after.buf, target.kind);
    if (check.report.status !== 'patched') {
      throw new Error(`on-disk verification returned ${check.report.status}`);
    }
  } catch (err) {
    let rolledBack = false;
    if (backupInfo) {
      try {
        atomicWriteFile(file, buf, stat.mode & 0o777);
        rolledBack = true;
      } catch { /* report original failure below */ }
    }
    return {
      ok: false, changed: false, status: 'stock', exitCode: 4,
      error: `post-patch verification failed: ${err.message}${rolledBack ? ' (backup restored)' : ''}`,
      backup: backupInfo ? backupInfo.path : null, report: info,
    };
  }

  const hashAfter = sha256(after.buf);
  let sign = { ok: true, skipped: true };
  if (!noResign && process.platform === 'darwin') {
    sign = resignMacTarget(file);
    if (!sign.ok) log(`warning: macOS re-signing failed: ${sign.error}`);
  }
  const finalReport = {
    ...targetInfo(target, after.buf, after.stat),
    ...analyzeBinary(after.buf, target.kind).report,
  };
  return {
    ok: true, changed: true, status: 'patched',
    exitCode: sign.ok ? 0 : 5,
    ...(sign.ok ? {} : { signError: sign.error }),
    backup: backupInfo ? backupInfo.path : null,
    backupCreated: backupInfo ? backupInfo.created : false,
    hashBefore, hashAfter, report: finalReport,
  };
}

/**
 * Restore a patched target from the newest backup that verifies as a stock
 * build of the same format. Never restores over an already-stock binary.
 */
async function restoreTarget(target, options = {}) {
  const { dryRun = false, noResign = false, log = () => {} } = options;
  const file = path.resolve(target.path);
  const { stat, buf } = readFileChecked(file);
  const hashBefore = sha256(buf);
  const current = analyzeBinary(buf, target.kind);
  const info = {
    ...targetInfo(target, buf, stat),
    gates: current.report.gates,
    format: current.report.format,
    arch: current.report.arch,
  };

  if (current.report.status === 'stock') {
    return {
      ok: true, changed: false, status: 'stock', alreadyStock: true, exitCode: 0,
      backup: null, hashBefore, hashAfter: hashBefore,
      report: { ...info, status: 'stock' },
    };
  }
  if (current.report.status !== 'patched' && current.report.status !== 'partial') {
    return {
      ok: false, changed: false, status: current.report.status, exitCode: 3,
      error: `refusing to restore over an unrecognised build (${current.report.detail || current.report.status})`,
      report: { ...info, status: current.report.status },
    };
  }

  const backups = listBackups(file);
  if (backups.length === 0) {
    return {
      ok: false, changed: false, status: current.report.status, exitCode: 1, code: 'NO_BACKUP',
      error: 'no .orig backup found next to the binary',
      report: { ...info, status: current.report.status },
    };
  }

  let chosen = null;
  const rejected = [];
  for (const candidate of backups) {
    try {
      const bstat = fs.statSync(candidate.path);
      const bdata = fs.readFileSync(candidate.path);
      const bscan = analyzeBinary(bdata, target.kind);
      if (bscan.report.status === 'stock') {
        chosen = { ...candidate, data: bdata, stat: bstat, report: bscan.report };
        break;
      }
      rejected.push(`${path.basename(candidate.path)} (${bscan.report.status})`);
    } catch (err) {
      rejected.push(`${path.basename(candidate.path)} (${err.message})`);
    }
  }
  if (!chosen) {
    return {
      ok: false, changed: false, status: current.report.status, exitCode: 1,
      error: `no valid stock backup found; rejected: ${rejected.join(', ')}`,
      report: { ...info, status: current.report.status },
    };
  }

  if (dryRun) {
    return {
      ok: true, changed: false, dryRun: true, wouldRestore: true, status: current.report.status,
      exitCode: 0, backup: chosen.path, hashBefore, hashAfter: hashBefore,
      report: { ...info, status: current.report.status },
    };
  }
  const unlocked = await waitForUnlocked(file, 3000);
  if (!unlocked) {
    return {
      ok: false, changed: false, status: current.report.status, exitCode: 1, code: 'FILE_LOCKED',
      error: 'file is locked by a running process; close Antigravity or pass --stop',
      report: { ...info, status: current.report.status },
    };
  }

  log(`restoring ${file} <- ${chosen.path}`);
  try {
    atomicWriteFile(file, chosen.data, (chosen.stat.mode & 0o777) || (stat.mode & 0o777));
  } catch (err) {
    return {
      ok: false, changed: false, status: current.report.status, exitCode: 1,
      error: `restore write failed: ${friendlyWriteError(err)}`, backup: chosen.path,
      report: { ...info, status: current.report.status },
    };
  }

  let after;
  try {
    after = readFileChecked(file);
    const check = analyzeBinary(after.buf, target.kind);
    if (check.report.status !== 'stock') {
      throw new Error(`restored file verified as ${check.report.status}`);
    }
  } catch (err) {
    return {
      ok: false, changed: false, status: current.report.status, exitCode: 4,
      error: `post-restore verification failed: ${err.message}`, backup: chosen.path,
      report: { ...info, status: current.report.status },
    };
  }

  const hashAfter = sha256(after.buf);
  let sign = { ok: true, skipped: true };
  if (!noResign && process.platform === 'darwin') {
    sign = resignMacTarget(file);
    if (!sign.ok) log(`warning: macOS re-signing failed: ${sign.error}`);
  }
  const finalReport = {
    ...targetInfo(target, after.buf, after.stat),
    ...analyzeBinary(after.buf, target.kind).report,
  };
  return {
    ok: true, changed: true, status: 'stock', restored: true,
    exitCode: sign.ok ? 0 : 5,
    ...(sign.ok ? {} : { signError: sign.error }),
    backup: chosen.path, hashBefore, hashAfter, report: finalReport,
  };
}

module.exports = {
  analyzeBinary,
  checkTarget,
  patchTarget,
  restoreTarget,
  makeReport,
  readFileChecked,
};
