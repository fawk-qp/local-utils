'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '?';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MiB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** UTC timestamp in the same format the original patcher uses for .orig files. */
function backupStamp(mtimeMs) {
  const d = new Date(mtimeMs);
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}-`
    + `${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`;
}

function liveStamp() {
  const d = new Date();
  return `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}`
    + `-${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}`;
}

function writeAll(fd, data) {
  let written = 0;
  while (written < data.length) {
    written += fs.writeSync(fd, data, written, data.length - written);
  }
}

function unlinkQuiet(file) {
  try { fs.unlinkSync(file); } catch { /* ignore */ }
}

/**
 * Create a backup of stock bytes without ever overwriting an existing backup.
 * The name is compatible with the original patcher's `<file>.<size>-<stamp>.orig`
 * convention, so existing backups keep working with `restore`.
 */
function createBackup(file, data, stat) {
  const base = `${file}.${stat.size}-${backupStamp(stat.mtimeMs)}`;
  let target = `${base}.orig`;
  let n = 0;
  for (;;) {
    if (fs.existsSync(target)) {
      try {
        const existing = fs.readFileSync(target);
        if (existing.length === data.length && sha256(existing) === sha256(data)) {
          return { path: target, created: false };
        }
      } catch { /* try the next suffix */ }
      n++;
      target = `${base}-${n}.orig`;
      continue;
    }
    break;
  }

  const mode = stat.mode & 0o777;
  let fd;
  try {
    fd = fs.openSync(target, 'wx', mode || 0o644);
    writeAll(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    try { fs.chmodSync(target, mode); } catch { /* Windows */ }
    try { fs.utimesSync(target, stat.atime, stat.mtime); } catch { /* best effort */ }
    return { path: target, created: true };
  } catch (err) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    unlinkQuiet(target);
    throw err;
  }
}

function listBackups(file) {
  const dir = path.dirname(file);
  const prefix = `${path.basename(file)}.`;
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.orig')) continue;
    if (name.length <= prefix.length + 5) continue;
    const full = path.join(dir, name);
    try {
      const st = fs.statSync(full);
      if (st.isFile()) out.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
    } catch { /* raced with another process */ }
  }
  out.sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.path.localeCompare(a.path));
  return out;
}

/**
 * Write `data` to a temporary file next to `file`, fsync it, then atomically
 * rename it over `file`. Throws on any failure and removes the temporary file.
 */
function atomicWriteFile(file, data, mode) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.agpatch-clean.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  let fd;
  try {
    fd = fs.openSync(tmp, 'wx', mode || 0o644);
    writeAll(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    try { fs.chmodSync(tmp, mode || 0o644); } catch { /* Windows */ }
    fs.renameSync(tmp, file);
  } catch (err) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
    unlinkQuiet(tmp);
    throw err;
  }
}

function isFileLocked(file) {
  if (process.platform !== 'win32') return false;
  try {
    const fd = fs.openSync(file, 'r+');
    fs.closeSync(fd);
    return false;
  } catch (err) {
    return err.code !== 'ENOENT';
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForUnlocked(file, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!isFileLocked(file)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(200);
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

async function waitForProcessExit(pid, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  while (isPidAlive(pid)) {
    if (Date.now() >= deadline) return false;
    await sleep(250);
  }
  return true;
}

function findInPath(names, env = process.env, platform = process.platform) {
  const pathVar = env.PATH || env.Path || '';
  const dirs = pathVar.split(path.delimiter).filter(Boolean);
  const exts = platform === 'win32'
    ? (env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
    : [''];
  for (const dir of dirs) {
    for (const name of names) {
      const candidates = platform === 'win32' && !path.extname(name)
        ? exts.map((e) => name + e.toLowerCase())
        : [name];
      for (const c of candidates) {
        const full = path.join(dir, c);
        try {
          if (fs.statSync(full).isFile()) return full;
        } catch { /* next */ }
      }
    }
  }
  return null;
}

module.exports = {
  sha256,
  formatBytes,
  backupStamp,
  liveStamp,
  createBackup,
  listBackups,
  atomicWriteFile,
  isFileLocked,
  waitForUnlocked,
  isPidAlive,
  waitForProcessExit,
  findInPath,
  sleep,
};
