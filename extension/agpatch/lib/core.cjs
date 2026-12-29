'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { discoverTargets } = require('./targets.cjs');
const { checkTarget, patchTarget, restoreTarget } = require('./binary-target.cjs');
const { listBackups, waitForProcessExit } = require('./fileops.cjs');
const { stopProcessesForKinds, waitForProcessName } = require('./processes.cjs');
const { findAppBundle } = require('./signing.cjs');

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

function logLine(log, msg) {
  if (typeof log === 'function') log(msg);
}

function missingReports(missing) {
  return missing.map((p) => ({
    kind: 'unknown', path: p, status: 'missing', size: null, sha256: null,
    gates: [], detail: 'path does not exist', error: 'ENOENT',
  }));
}

async function waitForPidIfRequested(options) {
  const spec = options.waitFor;
  if (!spec) return { ok: true, waited: false };
  const timeoutMs = Math.max(1, options.waitTimeout || 120) * 1000;
  const text = String(spec).trim();
  if (/^\d+$/.test(text)) {
    const pid = Number(text);
    logLine(options.log, `waiting for PID ${pid} to exit (up to ${Math.round(timeoutMs / 1000)} s)...`);
    const ok = await waitForProcessExit(pid, timeoutMs);
    if (!ok) return { ok: false, waited: true, error: `timed out waiting for PID ${pid} to exit` };
    return { ok: true, waited: true };
  }
  logLine(options.log, `waiting for process "${text}" to exit (up to ${Math.round(timeoutMs / 1000)} s)...`);
  const res = await waitForProcessName(text, timeoutMs);
  if (!res.ok) {
    return {
      ok: false, waited: true,
      error: `timed out waiting for process "${text}" (still running: ${res.remaining.map((p) => `${p.name}#${p.pid}`).join(', ')})`,
    };
  }
  return { ok: true, waited: true };
}

function check(options = {}) {
  const disc = discoverTargets(options.paths || []);
  const reports = [...missingReports(disc.missing)];
  for (const target of disc.targets) {
    try {
      reports.push(checkTarget(target).report);
    } catch (err) {
      reports.push({
        kind: target.kind,
        path: path.resolve(target.path),
        status: 'error',
        size: null,
        sha256: null,
        gates: [],
        detail: err.message,
        error: err.code || 'ERROR',
      });
    }
  }

  const statuses = reports.map((r) => r.status);
  let status;
  let exitCode;
  if (reports.length === 0) {
    status = 'missing'; exitCode = 1;
  } else if (statuses.some((s) => s === 'error' || s === 'missing')) {
    status = statuses.includes('missing') ? 'missing' : 'error';
    exitCode = 1;
  } else if (statuses.every((s) => s === 'patched')) {
    status = 'patched'; exitCode = 0;
  } else if (statuses.includes('stock')) {
    status = statuses.some((s) => s !== 'stock' && s !== 'patched') ? 'mixed' : 'stock';
    exitCode = 2;
  } else if (statuses.every((s) => s === 'unsupported')) {
    status = 'unsupported'; exitCode = 3;
  } else if (statuses.some((s) => s === 'partial')) {
    status = 'partial'; exitCode = 3;
  } else {
    status = 'unsupported'; exitCode = 3;
  }
  return { command: 'check', ok: exitCode === 0, status, exitCode, targets: reports, missing: disc.missing };
}

function aggregate(results, describeFailure) {
  const failed = results.filter((r) => !r.ok);
  const signFailed = results.some((r) => r.ok && r.exitCode === 5);
  if (failed.length === 0) {
    return { status: 'patched', exitCode: signFailed ? 5 : 0 };
  }
  const codes = failed.map((r) => r.exitCode);
  let exitCode = 1;
  if (codes.includes(4)) exitCode = 4;
  else if (failed.every((r) => r.exitCode === 3)) exitCode = 3;
  else if (results.some((r) => r.ok)) exitCode = codes.includes(1) ? 1 : 3;
  const anyOk = results.some((r) => r.ok);
  const status = anyOk ? 'partial' : (failed.every((r) => r.status === 'unsupported') ? 'unsupported' : 'error');
  void describeFailure;
  return { status, exitCode };
}

function findAntigravityExeNear(targetFile) {
  let dir = path.dirname(path.resolve(targetFile));
  for (let i = 0; i < 7; i++) {
    for (const name of ['Antigravity.exe', 'Antigravity IDE.exe', 'antigravity.exe', 'Antigravity', 'antigravity']) {
      const candidate = path.join(dir, name);
      try {
        if (fs.statSync(candidate).isFile() && !candidate.toLowerCase().endsWith('language_server.exe')) return candidate;
      } catch { /* keep looking */ }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

async function launchAntigravity(targets, log) {
  const launched = [];
  const seen = new Set();
  for (const target of targets) {
    if (target.kind !== 'language_server') continue;
    const key = path.dirname(path.resolve(target.path));
    if (seen.has(key)) continue;
    seen.add(key);

    let command = null;
    let args = [];
    if (isMac) {
      const bundle = findAppBundle(target.path) || (fs.existsSync('/Applications/Antigravity.app') ? '/Applications/Antigravity.app' : null);
      if (bundle) { command = '/usr/bin/open'; args = ['-a', bundle]; }
    } else {
      command = findAntigravityExeNear(target.path);
      if (!command && isWin) {
        const fallback = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'antigravity', 'Antigravity.exe');
        if (fs.existsSync(fallback)) command = fallback;
      }
    }
    if (!command) {
      logLine(log, `no Antigravity executable found to launch for ${target.path}`);
      continue;
    }
    try {
      const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: false });
      child.on('error', (err) => logLine(log, `launch error: ${err.message}`));
      child.unref();
      launched.push(command);
      logLine(log, `launched: ${command}`);
    } catch (err) {
      logLine(log, `could not launch ${command}: ${err.message}`);
    }
  }
  return launched;
}

async function patch(options = {}) {
  const log = options.log || (() => {});
  const wait = await waitForPidIfRequested(options);
  if (!wait.ok) {
    return {
      command: 'patch', ok: false, status: 'error', exitCode: 1,
      error: wait.error, targets: [], wait: { ok: false },
    };
  }

  const disc = discoverTargets(options.paths || []);
  if (disc.missing.length > 0) {
    return {
      command: 'patch', ok: false, status: 'missing', exitCode: 1,
      error: `path not found: ${disc.missing.join(', ')}`,
      targets: missingReports(disc.missing),
    };
  }
  if (disc.targets.length === 0) {
    return {
      command: 'patch', ok: false, status: 'missing', exitCode: 1,
      error: 'no Antigravity language_server or agy binary found; pass --path <file>',
      targets: [],
    };
  }

  // Pre-scan everything before stopping any process or touching any file.
  const pre = [];
  for (const target of disc.targets) {
    try {
      pre.push({ target, report: checkTarget(target).report });
    } catch (err) {
      return {
        command: 'patch', ok: false, status: 'error', exitCode: 1,
        error: `cannot read ${target.path}: ${err.message}`,
        targets: [{ kind: target.kind, path: target.path, status: 'error', detail: err.message }],
      };
    }
  }

  if (options.dryRun) {
    let exitCode = 0;
    const targets = pre.map(({ target, report }) => {
      const canPatch = report.status === 'stock' || report.status === 'partial';
      if (report.status === 'unsupported') exitCode = 3;
      return { ...report, planned: canPatch, path: path.resolve(target.path) };
    });
    if (exitCode === 0 && !targets.some((t) => t.planned)) exitCode = targets.every((t) => t.status === 'patched') ? 0 : 3;
    return {
      command: 'patch', ok: exitCode === 0, dryRun: true, status: exitCode === 0 ? 'dry-run' : 'unsupported',
      exitCode, targets, missing: [],
    };
  }

  const toPatch = pre.filter(({ report }) => report.status === 'stock' || report.status === 'partial');
  if (options.stop && toPatch.length > 0) {
    const stopRes = await stopProcessesForKinds([...new Set(toPatch.map((p) => p.target.kind))], log);
    if (stopRes.remaining.length > 0) {
      log(`warning: processes still running after stop: ${stopRes.remaining.map((p) => `${p.name}#${p.pid}`).join(', ')}`);
    }
  }

  const results = [];
  for (const { target } of pre) {
    let res;
    try {
      res = await patchTarget(target, {
        backup: options.backup !== false,
        noResign: Boolean(options.noResign),
        log,
      });
    } catch (err) {
      res = { ok: false, changed: false, status: 'error', exitCode: 1, error: err.message, report: { path: target.path, kind: target.kind, status: 'error', detail: err.message } };
    }
    results.push(res);
  }

  const agg = aggregate(results);
  const anyPatched = results.some((r) => r.ok);
  let launchInfo = null;
  if (options.launch && anyPatched && (agg.exitCode === 0 || agg.exitCode === 5)) {
    const launched = await launchAntigravity(disc.targets, log);
    launchInfo = launched;
    if (launched.length === 0 && agg.exitCode === 0 && results.some((r) => r.ok && r.report && r.report.kind === 'language_server')) {
      agg.exitCode = 1;
    }
  }
  const out = {
    command: 'patch',
    ok: agg.exitCode === 0 || agg.exitCode === 5,
    status: agg.status,
    exitCode: agg.exitCode,
    targets: results.map((r) => ({
      ...(r.report || {}),
      changed: Boolean(r.changed),
      alreadyPatched: Boolean(r.alreadyPatched),
      backup: r.backup || null,
      ...(r.hashBefore ? { hashBefore: r.hashBefore } : {}),
      ...(r.hashAfter ? { hashAfter: r.hashAfter } : {}),
      ...(r.signError ? { signError: r.signError } : {}),
      ...(r.error ? { error: r.error } : {}),
      resultExitCode: r.exitCode,
    })),
  };
  if (launchInfo) out.launched = launchInfo;
  return out;
}

async function restore(options = {}) {
  const log = options.log || (() => {});
  const wait = await waitForPidIfRequested(options);
  if (!wait.ok) {
    return {
      command: 'restore', ok: false, status: 'error', exitCode: 1,
      error: wait.error, targets: [],
    };
  }

  const disc = discoverTargets(options.paths || []);
  if (disc.missing.length > 0) {
    return {
      command: 'restore', ok: false, status: 'missing', exitCode: 1,
      error: `path not found: ${disc.missing.join(', ')}`,
      targets: missingReports(disc.missing),
    };
  }
  if (disc.targets.length === 0) {
    return {
      command: 'restore', ok: false, status: 'missing', exitCode: 1,
      error: 'no Antigravity language_server or agy binary found; pass --path <file>',
      targets: [],
    };
  }

  const pre = [];
  for (const target of disc.targets) {
    try {
      pre.push({ target, report: checkTarget(target).report, backups: listBackups(path.resolve(target.path)) });
    } catch (err) {
      return {
        command: 'restore', ok: false, status: 'error', exitCode: 1,
        error: `cannot read ${target.path}: ${err.message}`, targets: [],
      };
    }
  }

  if (options.dryRun) {
    const targets = pre.map(({ target, report, backups }) => ({
      ...report,
      path: path.resolve(target.path),
      planned: (report.status === 'patched' || report.status === 'partial') && backups.length > 0,
      backups: backups.map((b) => b.path),
    }));
    const restorable = targets.some((t) => t.planned);
    const alreadyStock = targets.some((t) => t.status === 'stock');
    const bad = targets.filter((t) => !t.planned && t.status !== 'stock' && t.status !== 'patched');
    let exitCode = 0;
    let status;
    if (restorable) {
      status = 'dry-run';
    } else if (bad.length > 0) {
      const unsupportedOnly = bad.every((t) => t.status === 'unsupported');
      exitCode = unsupportedOnly ? 3 : 1;
      status = unsupportedOnly ? 'unsupported' : 'error';
    } else if (alreadyStock) {
      status = 'stock';
    } else {
      // Patched but no usable backup: nothing restore could do.
      exitCode = 1;
      status = 'error';
    }
    return {
      command: 'restore', ok: exitCode === 0, dryRun: true, status, exitCode, targets, missing: [],
    };
  }

  const needing = pre.filter(({ report, backups }) =>
    (report.status === 'patched' || report.status === 'partial') && backups.length > 0);
  if (options.stop && needing.length > 0) {
    const stopRes = await stopProcessesForKinds([...new Set(needing.map((p) => p.target.kind))], log);
    if (stopRes.remaining.length > 0) {
      log(`warning: processes still running after stop: ${stopRes.remaining.map((p) => `${p.name}#${p.pid}`).join(', ')}`);
    }
  }

  const results = [];
  for (const { target } of pre) {
    let res;
    try {
      res = await restoreTarget(target, { noResign: Boolean(options.noResign), log });
    } catch (err) {
      res = { ok: false, changed: false, status: 'error', exitCode: 1, error: err.message, report: { path: target.path, kind: target.kind, status: 'error', detail: err.message } };
    }
    results.push(res);
  }

  let exitCode;
  const failed = results.filter((r) => !r.ok);
  if (failed.length === 0) {
    exitCode = results.some((r) => r.exitCode === 5) ? 5 : 0;
  } else if (failed.some((r) => r.exitCode === 4)) {
    exitCode = 4;
  } else if (failed.every((r) => r.exitCode === 3)) {
    // Every failure refused to touch an unrecognised build -> "unsupported".
    exitCode = 3;
  } else {
    exitCode = 1;
  }
  const anyRestored = results.some((r) => r.ok);
  const status = failed.length === 0 ? 'stock' : anyRestored ? 'partial' : 'error';

  let launchInfo = null;
  if (options.launch && anyRestored && failed.length === 0) {
    const launched = await launchAntigravity(disc.targets, log);
    launchInfo = launched;
    if (launched.length === 0 && exitCode === 0 && results.some((r) => r.report && r.report.kind === 'language_server')) exitCode = 1;
  }
  const out = {
    command: 'restore',
    ok: exitCode === 0 || exitCode === 5,
    status,
    exitCode,
    targets: results.map((r) => ({
      ...(r.report || {}),
      changed: Boolean(r.changed),
      alreadyStock: Boolean(r.alreadyStock),
      restored: Boolean(r.restored),
      backup: r.backup || null,
      ...(r.hashBefore ? { hashBefore: r.hashBefore } : {}),
      ...(r.hashAfter ? { hashAfter: r.hashAfter } : {}),
      ...(r.signError ? { signError: r.signError } : {}),
      ...(r.error ? { error: r.error } : {}),
      resultExitCode: r.exitCode,
    })),
  };
  if (launchInfo) out.launched = launchInfo;
  return out;
}

module.exports = { check, patch, restore, launchAntigravity, findAntigravityExeNear };
