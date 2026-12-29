'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { findInPath } = require('./fileops.cjs');

const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

const LS_EXE = isWin ? 'language_server.exe' : 'language_server';
const AGY_EXE = isWin ? 'agy.exe' : 'agy';

function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function classifyKind(file) {
  const base = path.basename(file).toLowerCase();
  if (base === 'agy' || base === 'agy.exe') return 'agy';
  return 'language_server';
}

function normalizeKey(p) {
  let real = p;
  try { real = fs.realpathSync.native ? fs.realpathSync.native(p) : fs.realpathSync(p); } catch { /* keep */ }
  return isWin ? real.toLowerCase() : real;
}

function isTargetFileName(name) {
  const lower = name.toLowerCase();
  if (lower === 'agy' || lower === 'agy.exe') return true;
  if (lower === 'language_server' || lower === 'language_server.exe') return true;
  // Platform-specific binaries shipped inside editor extensions.
  if (/^language_server_(windows|linux|macos|darwin)(_|\.)[a-z0-9_.-]+$/i.test(name)
    && !lower.endsWith('.orig') && !lower.endsWith('.tmp') && !lower.endsWith('.bak')) return true;
  return false;
}

function walkTargets(root, maxDepth = 5, limit = 25) {
  const found = [];
  const skipDirs = new Set(['node_modules', '.git', 'cache', 'code cache', 'gpucache', 'logs', 'local storage']);

  function walk(dir, depth) {
    if (found.length >= limit || depth > maxDepth) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (found.length >= limit) return;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name.toLowerCase())) continue;
        walk(full, depth + 1);
      } else if (ent.isFile() && isTargetFileName(ent.name)) {
        found.push(full);
      }
    }
  }
  walk(root, 0);
  return found;
}

function addExisting(list, candidate, kindHint) {
  if (!candidate) return;
  if (!isFile(candidate)) return;
  list.push({ path: candidate, kind: kindHint || classifyKind(candidate), explicit: false });
}

function uniqTargets(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item || !item.path) continue;
    let key;
    try { key = normalizeKey(item.path); } catch { continue; }
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...item, path: path.resolve(item.path) });
  }
  return out;
}

function autoLanguageServerCandidates() {
  const list = [];
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  if (isWin) {
    const rels = [
      ['Programs', 'antigravity'],
      ['Programs', 'Antigravity IDE'],
      ['Programs', 'antigravity-ide'],
    ];
    for (const [base, name] of rels) {
      addExisting(list, path.join(localAppData, base, name, 'resources', 'bin', LS_EXE), 'language_server');
    }
    for (const root of [pf, pf86]) {
      for (const name of ['Antigravity', 'Antigravity IDE', 'antigravity', 'antigravity-ide']) {
        addExisting(list, path.join(root, name, 'resources', 'bin', LS_EXE), 'language_server');
      }
    }
    // Any similarly named app directory under %LOCALAPPDATA%\Programs.
    for (const base of [path.join(localAppData, 'Programs'), pf, pf86]) {
      let dirs = [];
      try { dirs = fs.readdirSync(base, { withFileTypes: true }); } catch { /* ignore */ }
      for (const d of dirs) {
        if (!d.isDirectory() || !d.name.toLowerCase().includes('antigravity')) continue;
        addExisting(list, path.join(base, d.name, 'resources', 'bin', LS_EXE), 'language_server');
        // Extension-bundled platform binaries inside the installed app.
        for (const p of walkTargets(path.join(base, d.name), 7, 10)) {
          if (path.basename(p).toLowerCase().startsWith('language_server_')) addExisting(list, p, 'language_server');
        }
      }
    }
    // Language servers bundled in editor extensions.
    const extRoots = [
      path.join(home, '.vscode', 'extensions'),
      path.join(home, '.vscode-insiders', 'extensions'),
      path.join(home, '.cursor', 'extensions'),
      path.join(home, '.windsurf', 'extensions'),
      path.join(home, '.antigravity', 'extensions'),
      path.join(appData, 'Antigravity', 'extensions'),
    ];
    for (const root of extRoots) {
      let dirs = [];
      try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
      for (const d of dirs) {
        if (!d.isDirectory() || !d.name.toLowerCase().includes('antigravity')) continue;
        for (const p of walkTargets(path.join(root, d.name), 6, 10)) addExisting(list, p, 'language_server');
      }
    }
  } else if (isMac) {
    const appRoots = ['/Applications', path.join(home, 'Applications')];
    for (const root of appRoots) {
      let dirs = [];
      try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
      for (const d of dirs) {
        if (!d.isDirectory() || !d.name.toLowerCase().includes('antigravity')) continue;
        const app = path.join(root, d.name);
        for (const sub of [
          ['Contents', 'Resources', 'bin', 'language_server'],
          ['Contents', 'resources', 'bin', 'language_server'],
          ['Contents', 'Resources', 'app', 'extensions', 'antigravity', 'bin'],
        ]) {
          const p = path.join(app, ...sub);
          if (isFile(p)) addExisting(list, p, 'language_server');
          else if (isDir(p)) {
            for (const f of walkTargets(p, 2, 10)) {
              if (path.basename(f).toLowerCase().startsWith('language_server_macos')) addExisting(list, f, 'language_server');
            }
          }
        }
        for (const p of walkTargets(path.join(app, 'Contents', 'Resources', 'app', 'extensions'), 4, 10)) {
          if (path.basename(p).toLowerCase().startsWith('language_server_')) addExisting(list, p, 'language_server');
        }
      }
    }
  } else {
    const dirs = [
      '/usr/share/antigravity',
      '/usr/share/antigravity-ide',
      '/opt/antigravity',
      '/opt/antigravity-ide',
      '/usr/lib/antigravity',
      '/usr/local/share/antigravity',
      path.join(home, '.local', 'share', 'antigravity'),
    ];
    for (const root of dirs) {
      addExisting(list, path.join(root, 'resources', 'bin', 'language_server'), 'language_server');
      for (const p of walkTargets(root, 6, 10)) {
        if (path.basename(p).toLowerCase().startsWith('language_server_')) addExisting(list, p, 'language_server');
      }
    }
    for (const base of ['/opt', '/usr/share', '/usr/local/share']) {
      let dlist = [];
      try { dlist = fs.readdirSync(base, { withFileTypes: true }); } catch { continue; }
      for (const d of dlist) {
        if (!d.isDirectory() || !d.name.toLowerCase().includes('antigravity')) continue;
        addExisting(list, path.join(base, d.name, 'resources', 'bin', 'language_server'), 'language_server');
      }
    }
  }
  return list;
}

function autoAgyCandidates() {
  const list = [];
  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');

  if (isWin) {
    addExisting(list, path.join(home, '.gemini', 'bin', 'agy.exe'), 'agy');
    addExisting(list, path.join(localAppData, 'agy', 'bin', 'agy.exe'), 'agy');
    addExisting(list, path.join(appData, 'agy', 'bin', 'agy.exe'), 'agy');
    addExisting(list, path.join(home, 'scoop', 'apps', 'agy', 'current', 'agy.exe'), 'agy');
  } else {
    addExisting(list, path.join(home, '.gemini', 'bin', 'agy'), 'agy');
    addExisting(list, path.join(home, '.local', 'bin', 'agy'), 'agy');
    addExisting(list, '/usr/local/bin/agy', 'agy');
    addExisting(list, '/usr/bin/agy', 'agy');
    addExisting(list, '/opt/antigravity/bin/agy', 'agy');
  }
  const inPath = findInPath(isWin ? ['agy.exe', 'agy'] : ['agy']);
  if (inPath) addExisting(list, inPath, 'agy');
  return list;
}

/**
 * Resolve one explicit --path value. Returns { targets, missing }.
 */
function resolveExplicitPath(rawPath) {
  const expanded = expandHome(String(rawPath || '').trim().replace(/^"(.*)"$/, '$1'));
  const resolved = path.resolve(expanded);
  const targets = [];
  if (!fs.existsSync(resolved)) return { targets, missing: [resolved] };
  let st;
  try { st = fs.statSync(resolved); } catch { return { targets, missing: [resolved] }; }

  if (st.isFile()) {
    targets.push({ path: resolved, kind: classifyKind(resolved), explicit: true });
    return { targets, missing: [] };
  }
  if (!st.isDirectory()) return { targets, missing: [resolved] };

  const seen = new Set();
  const push = (p) => {
    if (!isFile(p)) return;
    const key = normalizeKey(p);
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ path: p, kind: classifyKind(p), explicit: true });
  };

  // A directory that is itself a package root or an app bundle.
  const directRels = [
    ['resources', 'bin', LS_EXE],
    ['resources', 'bin', AGY_EXE],
    ['Contents', 'Resources', 'bin', 'language_server'],
    ['Contents', 'resources', 'bin', 'language_server'],
    ['bin', LS_EXE],
    ['bin', AGY_EXE],
    [LS_EXE],
    [AGY_EXE],
  ];
  for (const rel of directRels) push(path.join(resolved, ...rel));
  if (targets.length === 0) {
    for (const p of walkTargets(resolved, 5, 25)) push(p);
  }
  return { targets, missing: [] };
}

/**
 * Discover patch targets. When explicitPaths is non-empty, auto-discovery is
 * skipped: the user asked for exactly these paths.
 */
function discoverTargets(explicitPaths = []) {
  const missing = [];
  let raw = [];
  if (explicitPaths && explicitPaths.length > 0) {
    for (const p of explicitPaths) {
      const res = resolveExplicitPath(p);
      raw.push(...res.targets);
      missing.push(...res.missing);
    }
    return { targets: uniqTargets(raw), missing, explicit: true };
  }
  raw = [...autoLanguageServerCandidates(), ...autoAgyCandidates()];
  return { targets: uniqTargets(raw), missing, explicit: false };
}

module.exports = {
  discoverTargets,
  resolveExplicitPath,
  classifyKind,
  isTargetFileName,
  walkTargets,
  autoLanguageServerCandidates,
  autoAgyCandidates,
};
