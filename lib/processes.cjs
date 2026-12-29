'use strict';

const path = require('path');
const { spawnSync } = require('child_process');
const { sleep, isPidAlive } = require('./fileops.cjs');

function runQuiet(cmd, args, timeout = 15000) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true, timeout });
  if (res.error || res.status !== 0) return null;
  return res.stdout || '';
}

/** Return [{ pid, name }] for all visible processes. Best effort. */
function listProcesses() {
  const out = [];
  if (process.platform === 'win32') {
    const text = runQuiet('tasklist', ['/FO', 'CSV', '/NH']);
    if (!text) return out;
    for (const line of text.split(/\r?\n/)) {
      const m = /^"([^"]+)","(\d+)"/.exec(line);
      if (m) out.push({ pid: Number(m[2]), name: m[1].toLowerCase() });
    }
    return out;
  }
  let text = runQuiet('ps', ['-A', '-o', 'pid=,comm=']);
  if (text === null) text = runQuiet('ps', ['-e', '-o', 'pid=,comm=']);
  if (!text) return out;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (!m) continue;
    const name = path.basename(m[2]).toLowerCase();
    out.push({ pid: Number(m[1]), name });
  }
  return out;
}

function matchesKind(procName, kind) {
  const name = procName.toLowerCase();
  if (kind === 'agy') return name === 'agy' || name === 'agy.exe';
  if (kind === 'language_server') {
    if (name === 'language_server' || name === 'language_server.exe') return true;
    if (name.startsWith('language_server.')) return true;
    if (name === 'antigravity' || name === 'antigravity.exe') return true;
    if (name === 'antigravity ide' || name === 'antigravity ide.exe') return true;
    if (name === 'antigravity-ide' || name === 'antigravity-ide.exe') return true;
    return false;
  }
  return false;
}

function matchingProcesses(kinds) {
  const wanted = new Set(kinds);
  if (wanted.size === 0) return [];
  return listProcesses().filter((p) => p.pid !== process.pid && [...wanted].some((k) => matchesKind(p.name, k)));
}

async function waitGone(kinds, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const left = matchingProcesses(kinds);
    if (left.length === 0) return [];
    if (Date.now() >= deadline) return left;
    await sleep(250);
  }
}

/**
 * Stop Antigravity / language_server / agy processes that could keep the
 * target file locked. Only called when the user passed --stop (or the
 * extension's explicit confirmation). Never kills the current process.
 */
async function stopProcessesForKinds(kinds, log = () => {}) {
  const wanted = [...new Set(kinds)];
  const initial = matchingProcesses(wanted);
  if (initial.length === 0) return { stopped: [], remaining: [] };
  log(`Stopping ${initial.length} process(es): ${initial.map((p) => `${p.name}#${p.pid}`).join(', ')}`);

  if (process.platform === 'win32') {
    for (const p of initial) {
      runQuiet('taskkill', ['/PID', String(p.pid), '/T', '/F'], 15000);
    }
  } else {
    for (const p of initial) {
      try { process.kill(p.pid, 'SIGTERM'); } catch { /* already gone */ }
    }
    const left = await waitGone(wanted, 2000);
    for (const p of left) {
      try { process.kill(p.pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  }
  const remaining = await waitGone(wanted, 5000);
  return { stopped: initial, remaining };
}

function isAntigravityRunning() {
  return matchingProcesses(['language_server']).length > 0;
}

/**
 * Wait until no process matches an executable name (for `--wait-for`).
 * Matching is case-insensitive and accepts the name with or without `.exe`.
 */
async function waitForProcessName(name, timeoutMs) {
  const wanted = path.basename(String(name).trim()).toLowerCase().replace(/\.exe$/, '');
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const left = listProcesses().filter((p) => p.name.replace(/\.exe$/, '') === wanted);
    if (left.length === 0) return { ok: true, remaining: [] };
    if (Date.now() >= deadline) return { ok: false, remaining: left };
    await sleep(250);
  }
}

module.exports = {
  listProcesses,
  matchingProcesses,
  stopProcessesForKinds,
  isAntigravityRunning,
  matchesKind,
  isPidAlive,
  waitForProcessName,
};
