'use strict';

/**
 * Runs the bundled, pure-JavaScript agpatch CLI (agpatch/bin/agpatch.cjs) with
 * Electron's built-in Node runtime (`ELECTRON_RUN_AS_NODE=1`). No native
 * binaries are shipped with the extension.
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

/** Path to the bundled CLI script inside the installed extension. */
function resolveCli(extensionPath) {
  const cli = path.join(extensionPath, 'agpatch', 'bin', 'agpatch.cjs');
  if (!fs.existsSync(cli)) {
    throw new Error('Bundled agpatch CLI is missing. Reinstall the extension.');
  }
  return cli;
}

function childEnv(base) {
  return { ...base, ELECTRON_RUN_AS_NODE: '1' };
}

function logArgument(argument) {
  return argument.includes(' ') ? `"${argument}"` : argument;
}

/** Run the CLI and collect stdout/stderr. Resolves with { code, stdout, stderr }. */
function runCli(host, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    let cli;
    try {
      cli = resolveCli(host.extensionPath);
    } catch (err) {
      reject(err);
      return;
    }
    host.log(`$ node agpatch ${args.map(logArgument).join(' ')}`);
    const child = spawn(process.execPath, [cli, ...args], {
      env: childEnv(process.env),
      windowsHide: true,
      cwd: host.extensionPath,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      reject(new Error('agpatch timed out'));
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (stdout.trim().length > 0) host.log(stdout.trimEnd());
      if (stderr.trim().length > 0) host.log(stderr.trimEnd());
      resolve({ code: typeof code === 'number' ? code : 1, stdout, stderr });
    });
  });
}

/**
 * Start the CLI in a detached process that survives the editor exiting. Used
 * when the user applies the patch from inside Antigravity itself: the helper
 * waits for this editor process to exit, stops leftovers, patches and
 * optionally relaunches Antigravity. Output goes to log files.
 */
function spawnDetachedCli(host, args, logDirectory) {
  const cli = resolveCli(host.extensionPath);
  fs.mkdirSync(logDirectory, { recursive: true });
  const stdoutLog = path.join(logDirectory, 'agpatch.log');
  const stderrLog = path.join(logDirectory, 'agpatch.error.log');
  const header = `\n[${new Date().toISOString()}] $ node agpatch ${args.map(logArgument).join(' ')}\n`;

  const outFd = fs.openSync(stdoutLog, 'a');
  let errFd = outFd;
  try {
    try { fs.writeSync(outFd, header); } catch { /* best effort */ }
    try { errFd = fs.openSync(stderrLog, 'a'); } catch { errFd = outFd; }
    host.log(`detached helper started; log: ${stdoutLog}`);
    const child = spawn(process.execPath, [cli, ...args], {
      env: childEnv(process.env),
      detached: true,
      stdio: ['ignore', outFd, errFd],
      windowsHide: true,
      cwd: host.extensionPath,
    });
    child.on('error', (err) => host.log(`detached helper error: ${err.message}`));
    child.unref();
    return { pid: child.pid, stdoutLog, stderrLog };
  } finally {
    try { fs.closeSync(outFd); } catch { /* ignore */ }
    if (errFd !== outFd) {
      try { fs.closeSync(errFd); } catch { /* ignore */ }
    }
  }
}

module.exports = { resolveCli, childEnv, runCli, spawnDetachedCli };
