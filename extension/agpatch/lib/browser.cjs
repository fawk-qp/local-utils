'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { GITHUB_URL } = require('./thanks.cjs');

function isSafeUrl(url) {
  return /^https?:\/\/[^\s"'<>]+$/i.test(String(url));
}

function launchTarget(target, options = {}) {
  const platform = options.platform || process.platform;
  const spawnFn = options.spawn || spawn;

  let command;
  let args;
  if (platform === 'win32') {
    command = process.env.ComSpec || 'cmd.exe';
    args = ['/d', '/c', 'start', '', target];
  } else if (platform === 'darwin') {
    command = 'open';
    args = [target];
  } else {
    command = 'xdg-open';
    args = [target];
  }

  try {
    const child = spawnFn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    if (child && typeof child.on === 'function') child.on('error', () => {});
    if (child && typeof child.unref === 'function') child.unref();
    return true;
  } catch {
    return false;
  }
}

/** Open an http(s) URL in the default browser. Returns true if a launch was attempted. */
function openUrl(url, options = {}) {
  const target = String(url);
  if (!isSafeUrl(target)) return false;
  return launchTarget(target, options);
}

/** Open an existing local file in the default browser/application. */
function openFile(filePath, options = {}) {
  if (!filePath) return false;
  const resolved = path.resolve(String(filePath));
  try {
    if (!fs.statSync(resolved).isFile()) return false;
  } catch {
    return false;
  }
  return launchTarget(pathToFileURL(resolved).href, options);
}

module.exports = { openUrl, openFile, isSafeUrl, launchTarget, GITHUB_URL };
