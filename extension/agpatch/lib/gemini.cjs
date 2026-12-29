'use strict';

/**
 * Gemini CLI (@google/gemini-cli) client-side region check patch.
 *
 * Gemini CLI calls Google's LoadCodeAssist API. In unsupported regions the
 * response contains ineligibleTiers[UNSUPPORTED_LOCATION] and the bundled JS
 * calls throwIneligibleOrProjectIdError(<tier>) to abort onboarding. This
 * module replaces that client-side abort with a fallback project object.
 *
 * Like the original `gemini-cli-patch.cjs` it keeps the same marker comment
 * and replacement shape, so bundles patched by either tool are recognised.
 * The server-side location check is NOT bypassed by this client-side patch.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const {
  sha256, createBackup, listBackups, atomicWriteFile, findInPath,
} = require('./fileops.cjs');

const MARKER = '/*gemini-cli-region-patch*/';
const CALL_SOURCE = 'throwIneligibleOrProjectIdError\\s*\\(\\s*[A-Za-z_$][\\w$]*\\s*\\)\\s*;';
const PROJECT_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

function countRegex(text, source) {
  const re = new RegExp(source, 'g');
  let count = 0;
  while (re.exec(text) !== null) {
    count++;
    if (re.lastIndex === 0) break;
  }
  return count;
}

function countOccurrences(text, needle) {
  let count = 0;
  let index = 0;
  while ((index = text.indexOf(needle, index)) !== -1) {
    count++;
    index += needle.length;
  }
  return count;
}

/** Runtime project expression placed inside the patched bundle. */
function buildProjectExpression(project) {
  const baked = project ? JSON.stringify(project) : '"region-patch"';
  return 'process.env["GEMINI_CLI_PATCH_PROJECT"] || '
    + 'process.env["GOOGLE_CLOUD_PROJECT"] || '
    + 'process.env["GOOGLE_CLOUD_PROJECT_ID"] || '
    + baked;
}

function replacementText(project) {
  return `return { projectId: ${buildProjectExpression(project)}, userTier: "standard-tier", `
    + `userTierName: "Standard", hasOnboardedPreviously: true }; ${MARKER}`;
}

function walkJsFiles(dir, depth, out, maxDepth = 4) {
  if (depth > maxDepth) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJsFiles(full, depth + 1, out, maxDepth);
    else if (ent.isFile() && /\.(js|mjs|cjs)$/.test(ent.name)) out.push(full);
  }
}

function collectBundleFiles(root) {
  let st;
  try { st = fs.statSync(root); } catch { return []; }
  if (st.isFile()) return [root];
  const bundle = path.join(root, 'bundle');
  const searchRoot = fs.existsSync(bundle) && fs.statSync(bundle).isDirectory() ? bundle : root;
  const files = [];
  walkJsFiles(searchRoot, 0, files);
  return files.sort();
}

function resolvePackageRoot(inputPath) {
  const resolved = path.resolve(inputPath);
  let st;
  try { st = fs.statSync(resolved); } catch { return null; }
  if (st.isFile()) return path.dirname(resolved);
  if (fs.existsSync(path.join(resolved, 'bundle'))) return resolved;
  if (path.basename(resolved) === 'bundle') return path.dirname(resolved);
  const nested = path.join(resolved, 'node_modules', '@google', 'gemini-cli');
  if (fs.existsSync(nested)) return nested;
  return resolved;
}

function npmGlobalRoot() {
  const npm = findInPath(process.platform === 'win32' ? ['npm.cmd', 'npm.exe', 'npm'] : ['npm']);
  if (!npm) return null;
  // On Windows npm is a .cmd shim, so it has to run through the shell. Pass a
  // single command string there: an args array together with shell: true
  // triggers Node's DEP0190 warning.
  const res = process.platform === 'win32'
    ? spawnSync(`"${npm}" root -g`, [], { encoding: 'utf8', timeout: 15000, windowsHide: true, shell: true })
    : spawnSync(npm, ['root', '-g'], { encoding: 'utf8', timeout: 15000, windowsHide: true });
  if (res.error || res.status !== 0 || !res.stdout) return null;
  const root = res.stdout.trim();
  return root ? root : null;
}

function defaultPackageCandidates(env = process.env) {
  const home = os.homedir();
  const candidates = [];
  const npmRoot = npmGlobalRoot();
  if (npmRoot) candidates.push(path.join(npmRoot, '@google', 'gemini-cli'));

  if (process.platform === 'win32') {
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    candidates.push(
      path.join(appData, 'npm', 'node_modules', '@google', 'gemini-cli'),
      path.join(localAppData, 'npm', 'node_modules', '@google', 'gemini-cli'),
      path.join(env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node_modules', '@google', 'gemini-cli'),
      path.join(home, 'scoop', 'apps', 'nodejs', 'current', 'node_modules', '@google', 'gemini-cli'),
      path.join(home, '.bun', 'install', 'global', 'node_modules', '@google', 'gemini-cli'),
    );
  } else {
    candidates.push(
      '/usr/local/lib/node_modules/@google/gemini-cli',
      '/usr/lib/node_modules/@google/gemini-cli',
      path.join(home, '.npm-global', 'lib', 'node_modules', '@google', 'gemini-cli'),
      path.join(home, '.local', 'share', 'pnpm', 'global', '5', 'node_modules', '@google', 'gemini-cli'),
      path.join(home, '.bun', 'install', 'global', 'node_modules', '@google', 'gemini-cli'),
      path.join(home, '.local', 'lib', 'node_modules', '@google', 'gemini-cli'),
    );
  }
  return [...new Set(candidates)];
}

function findGeminiPackage(options = {}, env = process.env) {
  if (options.path) {
    const resolved = path.resolve(String(options.path).trim().replace(/^"(.*)"$/, '$1'));
    if (!fs.existsSync(resolved)) return { root: null, missing: resolved };
    return { root: resolvePackageRoot(resolved), missing: null };
  }
  if (env.GEMINI_CLI_PATCH_PATH && fs.existsSync(env.GEMINI_CLI_PATCH_PATH)) {
    return { root: resolvePackageRoot(path.resolve(env.GEMINI_CLI_PATCH_PATH)), missing: null };
  }
  for (const candidate of defaultPackageCandidates(env)) {
    if (fs.existsSync(candidate)) return { root: candidate, missing: null };
  }
  return { root: null, missing: null };
}

function inspectGeminiFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { path: file, relevant: false, status: 'error', calls: 0, markers: 0, error: err.message };
  }
  const calls = countRegex(text, CALL_SOURCE);
  const markers = countOccurrences(text, MARKER);
  const relevant = calls > 0 || markers > 0;
  const status = !relevant ? 'irrelevant' : calls > 0 ? 'stock' : 'patched';
  return { path: file, relevant, status, calls, markers };
}

function summarizeGemini(states) {
  const relevant = states.filter((s) => s.relevant);
  const errored = states.filter((s) => s.status === 'error');
  if (errored.length > 0) return { relevant, status: 'error', exitCode: 1 };
  if (relevant.length === 0) return { relevant, status: 'unsupported', exitCode: 3 };
  const anyStock = relevant.some((s) => s.calls > 0);
  if (anyStock) return { relevant, status: 'stock', exitCode: 2 };
  const allPatched = relevant.every((s) => s.markers > 0);
  if (allPatched) return { relevant, status: 'patched', exitCode: 0 };
  return { relevant, status: 'unsupported', exitCode: 3 };
}

function publicFile(state) {
  return {
    path: state.path,
    status: state.status,
    calls: state.calls,
    markers: state.markers,
    ...(state.sha256 ? { sha256: state.sha256 } : {}),
    ...(state.backup ? { backup: state.backup } : {}),
    ...(state.changed !== undefined ? { changed: state.changed } : {}),
    ...(state.error ? { error: state.error } : {}),
  };
}

function geminiCheck(options = {}, env = process.env) {
  const found = findGeminiPackage(options, env);
  if (!found.root) {
    const message = found.missing
      ? `path does not exist: ${found.missing}`
      : 'Gemini CLI (@google/gemini-cli) was not found. Install it with: npm install -g @google/gemini-cli, or pass --path <package-dir>';
    return { command: 'check', target: 'gemini', ok: false, status: 'missing', exitCode: 1, error: message, files: [] };
  }
  const files = collectBundleFiles(found.root);
  if (files.length === 0) {
    return { command: 'check', target: 'gemini', ok: false, status: 'error', exitCode: 1, error: `no bundle JS files found in ${found.root}`, packageRoot: found.root, files: [] };
  }
  const states = files.map(inspectGeminiFile);
  const sum = summarizeGemini(states);
  const relevant = sum.relevant.map(publicFile);
  const out = {
    command: 'check', target: 'gemini', ok: sum.exitCode === 0,
    status: sum.status === 'stock' ? 'stock' : sum.status, exitCode: sum.exitCode,
    packageRoot: found.root, files: relevant, scannedFiles: files.length,
  };
  if (sum.status === 'unsupported') out.detail = 'Gemini CLI region check was not detected in the bundle; layout probably changed';
  if (sum.status === 'error') out.detail = 'some bundle files could not be read';
  return out;
}

/**
 * Return a real Node.js executable for `node --check`.
 *
 * When running from the standalone SEA build (`agpatch.exe`), process.execPath
 * is agpatch.exe itself and cannot behave like `node --check`, so we look for
 * an installed Node.js instead (Gemini CLI is a Node.js app anyway).
 */
function isSeaRuntime() {
  try {
    const sea = require('node:sea');
    return Boolean(sea && typeof sea.isSea === 'function' && sea.isSea());
  } catch {
    return false;
  }
}

function nodeForSyntaxCheck(env = process.env) {
  if (!isSeaRuntime()) return process.execPath;
  if (env.AGPATCH_NODE) {
    try {
      if (fs.statSync(env.AGPATCH_NODE).isFile()) return env.AGPATCH_NODE;
    } catch { /* fall back to PATH */ }
  }
  const names = process.platform === 'win32' ? ['node.exe'] : ['node'];
  return findInPath(names, env, process.platform);
}

function missingNodeMessage() {
  return 'node --check needs a Node.js executable: agpatch.exe is a bundled runtime and cannot run as node --check; install Node.js or set AGPATCH_NODE=<path to node>';
}

/** Write temp file, verify syntax with `node --check`, then rename over target. */
function writeVerifiedJs(file, text, mode) {
  const ext = path.extname(file) || '.js';
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file, ext)}.agpatch-clean.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp${ext}`);
  const m = mode & 0o777;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: m || 0o644, flag: 'wx' });
    const nodeBin = nodeForSyntaxCheck();
    if (!nodeBin) throw new Error(missingNodeMessage());
    const check = spawnSync(nodeBin, ['--check', tmp], {
      encoding: 'utf8', timeout: 120000, windowsHide: true,
    });
    if (check.error) throw new Error(`node --check failed to start (${nodeBin}): ${check.error.message}`);
    if (check.status !== 0) {
      const msg = (check.stderr || check.stdout || `node --check exited with ${check.status}`).trim();
      throw new Error(`syntax check failed: ${msg}`);
    }
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

/** Write the already-trusted backup content atomically (no syntax check needed). */
function writeRollback(file, data, mode) {
  atomicWriteFile(file, data, mode & 0o777);
}

/**
 * Syntax-check `data` as if it were the bundle file `file`. A temp copy with
 * the same extension is required: `node --check path.orig` cannot tell that a
 * backup of an ESM `.js` bundle is a module, and would report a false error.
 */
function checkTextSyntax(file, data) {
  const ext = path.extname(file) || '.js';
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file, ext)}.agpatch-clean.${process.pid}.${crypto.randomBytes(4).toString('hex')}.syntax${ext}`);
  try {
    fs.writeFileSync(tmp, data, { mode: 0o600, flag: 'wx' });
    const nodeBin = nodeForSyntaxCheck();
    if (!nodeBin) return { ok: false, message: missingNodeMessage() };
    const check = spawnSync(nodeBin, ['--check', tmp], {
      encoding: 'utf8', timeout: 120000, windowsHide: true,
    });
    if (check.error) return { ok: false, message: `node --check failed to start (${nodeBin}): ${check.error.message}` };
    if (check.status !== 0) {
      return { ok: false, message: (check.stderr || check.stdout || `node --check exited with ${check.status}`).trim() };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err.message };
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

function geminiPatch(options = {}, env = process.env) {
  const found = findGeminiPackage(options, env);
  if (!found.root) {
    const message = found.missing
      ? `path does not exist: ${found.missing}`
      : 'Gemini CLI (@google/gemini-cli) was not found. Install it with: npm install -g @google/gemini-cli, or pass --path <package-dir>';
    return { command: 'patch', target: 'gemini', ok: false, status: 'missing', exitCode: 1, error: message, files: [] };
  }
  const files = collectBundleFiles(found.root);
  if (files.length === 0) {
    return { command: 'patch', target: 'gemini', ok: false, status: 'error', exitCode: 1, error: `no bundle JS files found in ${found.root}`, packageRoot: found.root, files: [] };
  }

  const states = files.map(inspectGeminiFile);
  const errored = states.filter((s) => s.status === 'error');
  if (errored.length > 0) {
    return {
      command: 'patch', target: 'gemini', ok: false, status: 'error', exitCode: 1,
      error: `cannot read: ${errored.map((s) => s.path).join(', ')}`, packageRoot: found.root,
      files: errored.map(publicFile),
    };
  }
  const relevant = states.filter((s) => s.relevant);
  const stockStates = relevant.filter((s) => s.calls > 0);

  if (relevant.length === 0) {
    return {
      command: 'patch', target: 'gemini', ok: false, status: 'unsupported', exitCode: 3,
      error: 'Gemini CLI region check was not found in the bundle. Nothing was modified.',
      packageRoot: found.root, files: [],
    };
  }
  if (stockStates.length === 0) {
    if (relevant.every((s) => s.markers > 0)) {
      return {
        command: 'patch', target: 'gemini', ok: true, status: 'patched', changed: false,
        alreadyPatched: true, exitCode: 0, packageRoot: found.root,
        files: relevant.map((s) => ({ ...publicFile(s), changed: false })),
      };
    }
    return {
      command: 'patch', target: 'gemini', ok: false, status: 'unsupported', exitCode: 3,
      error: 'Gemini CLI bundle is in an unexpected state. Nothing was modified.',
      packageRoot: found.root, files: relevant.map(publicFile),
    };
  }

  if (options.dryRun) {
    return {
      command: 'patch', target: 'gemini', ok: true, dryRun: true, status: 'dry-run', exitCode: 0,
      packageRoot: found.root,
      files: relevant.map((s) => ({
        ...publicFile(s),
        planned: s.calls > 0,
        ...(s.calls > 0 ? { sitesToPatch: s.calls } : {}),
      })),
    };
  }

  const replacement = replacementText(options.project);
  const results = [];
  let anyFailed = false;

  for (const state of stockStates) {
    const file = state.path;
    const entry = { path: file, status: 'stock', calls: state.calls, markers: state.markers, changed: false };
    let stat;
    let rawBefore;
    let original;
    try {
      stat = fs.statSync(file);
      rawBefore = fs.readFileSync(file);
      original = rawBefore.toString('utf8');
    } catch (err) {
      results.push({ ...entry, status: 'error', error: `read failed: ${err.message}` });
      anyFailed = true;
      continue;
    }
    const updated = original.replace(new RegExp(CALL_SOURCE, 'g'), replacement);
    if (updated === original || countRegex(updated, CALL_SOURCE) !== 0) {
      results.push({ ...entry, status: 'error', error: 'internal error: replacement did not remove all call sites' });
      anyFailed = true;
      continue;
    }
    const expectedSites = state.calls;

    let backup = null;
    if (options.backup !== false) {
      try {
        const b = createBackup(file, rawBefore, stat);
        backup = b.path;
        if (options.log) options.log(b.created ? `backup created: ${b.path}` : `backup already exists: ${b.path}`);
      } catch (err) {
        results.push({ ...entry, status: 'error', error: `could not create backup: ${err.message}` });
        anyFailed = true;
        continue;
      }
    }

    try {
      writeVerifiedJs(file, updated, stat.mode & 0o777);
    } catch (err) {
      // The target was never replaced if the syntax check failed; if the
      // rename failed after a successful check, the original is still intact.
      results.push({ ...entry, status: 'error', error: `write failed: ${err.message}`, ...(backup ? { backup } : {}) });
      anyFailed = true;
      continue;
    }

    // Re-read and confirm that the marker is now present exactly as expected.
    let afterText;
    try {
      afterText = fs.readFileSync(file, 'utf8');
    } catch (err) {
      afterText = '';
    }
    if (countRegex(afterText, CALL_SOURCE) !== 0 || countOccurrences(afterText, MARKER) === 0) {
      // Roll back from the in-memory original to avoid leaving a half state.
      try { writeRollback(file, rawBefore, stat.mode & 0o777); } catch { /* reported below */ }
      results.push({ ...entry, status: 'error', error: 'post-patch verification failed; original content restored', ...(backup ? { backup } : {}) });
      anyFailed = true;
      continue;
    }

    results.push({
      ...entry,
      status: 'patched',
      changed: true,
      calls: 0,
      markers: countOccurrences(afterText, MARKER),
      sitesPatched: expectedSites,
      sha256Before: sha256(rawBefore),
      sha256After: sha256(Buffer.from(afterText, 'utf8')),
      ...(backup ? { backup } : {}),
    });
    if (options.log) options.log(`  patched      ${file} (${expectedSites} site(s))`);
  }

  const failed = results.filter((r) => r.status === 'error');
  const changed = results.filter((r) => r.changed);
  const unchangedPatched = relevant.filter((s) => s.calls === 0).map((s) => ({ ...publicFile(s), changed: false }));

  // If some stock file failed while others succeeded, report partial failure.
  const exitCode = failed.length > 0 ? 1 : 0;
  return {
    command: 'patch', target: 'gemini', ok: exitCode === 0,
    status: failed.length === 0 ? 'patched' : changed.length > 0 ? 'partial' : 'error',
    changed: changed.length > 0, exitCode, packageRoot: found.root,
    sites: changed.reduce((n, r) => n + (r.sitesPatched || 0), 0),
    ...(options.project ? { project: options.project } : {}),
    files: [...changed, ...failed, ...unchangedPatched].map((f) => ({
      ...f,
      ...(f.sha256Before ? { sha256Before: f.sha256Before } : {}),
      ...(f.sha256After ? { sha256After: f.sha256After } : {}),
    })),
    ...(failed.length > 0 ? { error: failed.map((f) => `${f.path}: ${f.error}`).join('; ') } : {}),
  };
}

function geminiRestore(options = {}, env = process.env) {
  const found = findGeminiPackage(options, env);
  if (!found.root) {
    const message = found.missing
      ? `path does not exist: ${found.missing}`
      : 'Gemini CLI (@google/gemini-cli) was not found. Install it with: npm install -g @google/gemini-cli, or pass --path <package-dir>';
    return { command: 'restore', target: 'gemini', ok: false, status: 'missing', exitCode: 1, error: message, files: [] };
  }
  const files = collectBundleFiles(found.root);
  if (files.length === 0) {
    return { command: 'restore', target: 'gemini', ok: false, status: 'error', exitCode: 1, error: `no bundle JS files found in ${found.root}`, packageRoot: found.root, files: [] };
  }
  const states = files.map(inspectGeminiFile);
  const errored = states.filter((s) => s.status === 'error');
  if (errored.length > 0) {
    return {
      command: 'restore', target: 'gemini', ok: false, status: 'error', exitCode: 1,
      error: `cannot read: ${errored.map((s) => s.path).join(', ')}`, packageRoot: found.root,
      files: errored.map(publicFile),
    };
  }
  const relevant = states.filter((s) => s.relevant);
  if (relevant.length === 0) {
    return {
      command: 'restore', target: 'gemini', ok: false, status: 'unsupported', exitCode: 3,
      error: 'Gemini CLI region check was not found in the bundle; nothing to restore.',
      packageRoot: found.root, files: [],
    };
  }

  // A clean stock bundle has the call sites and no marker. Anything with the
  // marker (fully or partially patched) needs restoring from a stock backup.
  const patchedFiles = relevant.filter((s) => s.markers > 0);
  if (patchedFiles.length === 0) {
    return {
      command: 'restore', target: 'gemini', ok: true, status: 'stock', changed: false,
      alreadyStock: true, exitCode: 0, packageRoot: found.root,
      files: relevant.map((s) => ({ ...publicFile(s), changed: false })),
    };
  }

  if (options.dryRun) {
    const planned = patchedFiles.map((s) => {
      const backups = listBackups(s.path);
      const valid = backups.find((b) => {
        try { return countRegex(fs.readFileSync(b.path, 'utf8'), CALL_SOURCE) > 0; } catch { return false; }
      });
      return {
        ...publicFile(s), planned: Boolean(valid), backup: valid ? valid.path : null,
        ...(valid ? {} : { error: 'no stock .orig backup found' }),
      };
    });
    const ok = planned.every((p) => p.planned);
    return {
      command: 'restore', target: 'gemini', ok, dryRun: true, status: ok ? 'dry-run' : 'error',
      exitCode: ok ? 0 : 1, packageRoot: found.root, files: planned,
      ...(ok ? {} : { error: 'some patched files have no valid stock .orig backup' }),
    };
  }

  const results = [];
  let anyFailed = false;
  for (const state of patchedFiles) {
    const file = state.path;
    const entry = { path: file, status: 'patched', calls: state.calls, markers: state.markers, changed: false };
    const backups = listBackups(file);
    let chosen = null;
    const rejected = [];
    for (const b of backups) {
      try {
        const data = fs.readFileSync(b.path);
        const text = data.toString('utf8');
        if (countRegex(text, CALL_SOURCE) > 0) {
          chosen = { ...b, data, text };
          break;
        }
        rejected.push(`${path.basename(b.path)} (not a stock bundle)`);
      } catch (err) {
        rejected.push(`${path.basename(b.path)} (${err.message})`);
      }
    }
    if (!chosen) {
      results.push({
        ...entry, status: 'error',
        error: backups.length === 0
          ? 'no .orig backup found next to the file'
          : `no valid stock backup found; rejected: ${rejected.join(', ')}`,
      });
      anyFailed = true;
      continue;
    }
    let stat;
    let rawBefore;
    try {
      stat = fs.statSync(file);
      rawBefore = fs.readFileSync(file);
    } catch (err) {
      results.push({ ...entry, status: 'error', error: `read failed: ${err.message}` });
      anyFailed = true;
      continue;
    }
    // Validate the backup syntax before touching the target. This runs on a
    // temp copy with the target's extension, not on the `.orig` file itself.
    const syntax = checkTextSyntax(file, chosen.data);
    if (!syntax.ok) {
      results.push({ ...entry, status: 'error', error: `backup failed syntax check: ${syntax.message}` });
      anyFailed = true;
      continue;
    }
    try {
      atomicWriteFile(file, chosen.data, stat.mode & 0o777);
    } catch (err) {
      results.push({ ...entry, status: 'error', error: `restore write failed: ${err.message}`, backup: chosen.path });
      anyFailed = true;
      continue;
    }
    let afterText;
    try { afterText = fs.readFileSync(file, 'utf8'); } catch { afterText = ''; }
    if (countRegex(afterText, CALL_SOURCE) === 0 || countOccurrences(afterText, MARKER) !== 0) {
      // Put the patched bytes back if the restored file does not verify.
      try { writeRollback(file, rawBefore, stat.mode & 0o777); } catch { /* reported below */ }
      results.push({ ...entry, status: 'error', error: 'post-restore verification failed; previous patched file restored', backup: chosen.path });
      anyFailed = true;
      continue;
    }
    results.push({
      ...entry, status: 'stock', changed: true, calls: countRegex(afterText, CALL_SOURCE), markers: 0,
      backup: chosen.path, sha256Before: sha256(rawBefore), sha256After: sha256(chosen.data),
    });
    if (options.log) options.log(`  restored     ${file} <- ${path.basename(chosen.path)}`);
  }

  const failed = results.filter((r) => r.status === 'error');
  const restored = results.filter((r) => r.changed);
  const touched = new Set(results.map((r) => r.path));
  const untouchedStock = relevant
    .filter((s) => s.calls > 0 && s.markers === 0 && !touched.has(s.path))
    .map((s) => ({ ...publicFile(s), changed: false }));
  return {
    command: 'restore', target: 'gemini', ok: !anyFailed,
    status: anyFailed ? (restored.length > 0 ? 'partial' : 'error') : 'stock',
    changed: restored.length > 0, exitCode: anyFailed ? 1 : 0, packageRoot: found.root,
    files: [...restored, ...failed, ...untouchedStock],
    ...(anyFailed ? { error: failed.map((f) => `${f.path}: ${f.error}`).join('; ') } : {}),
  };
}

function validateProject(project) {
  const value = String(project || '').trim();
  return PROJECT_RE.test(value) ? value : null;
}

module.exports = {
  MARKER,
  CALL_SOURCE,
  buildProjectExpression,
  replacementText,
  collectBundleFiles,
  resolvePackageRoot,
  findGeminiPackage,
  geminiCheck,
  geminiPatch,
  geminiRestore,
  validateProject,
};
