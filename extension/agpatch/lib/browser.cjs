'use strict';

const { spawn } = require('child_process');

const GITHUB_URL = 'https://github.com/fawk-qp/local-utils';

function isSafeUrl(url) {
  return /^https?:\/\/[^\s"'<>]+$/i.test(String(url));
}

/** Open an http(s) URL in the default browser. Returns true if a launch was attempted. */
function openUrl(url, options = {}) {
  const target = String(url);
  if (!isSafeUrl(target)) return false;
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

module.exports = { openUrl, isSafeUrl, GITHUB_URL };
