'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CLI = path.join(__dirname, '..', '..', 'bin', 'agpatch.cjs');

function makeTmpDir(prefix = 'agpatch-clean-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runCli(args, opts = {}) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: opts.timeout || 180000,
    windowsHide: true,
    cwd: opts.cwd,
    env: opts.env || process.env,
  });
  return {
    code: res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    error: res.error || null,
  };
}

function body(size, fill = 0x90, patches = []) {
  const b = Buffer.alloc(size, fill);
  for (const [off, bytes] of patches) Buffer.from(bytes).copy(b, off);
  return b;
}

function parseJson(stdout) {
  return JSON.parse(stdout.trim());
}

module.exports = { CLI, makeTmpDir, runCli, body, parseJson };
