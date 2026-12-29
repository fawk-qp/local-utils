'use strict';

/**
 * Pure helpers for the Antigravity Clean Patch extension: argument builders,
 * CLI JSON parsing and status presentation. No VS Code or Node APIs here so
 * the module can be unit-tested with plain `node --test`.
 */

function customPathArg(customPath) {
  const trimmed = typeof customPath === 'string' ? customPath.trim() : '';
  return trimmed.length > 0 ? ['--path', trimmed] : [];
}

function buildCheckArgs(customPath) {
  return ['--check', '--json', ...customPathArg(customPath)];
}

/**
 * Patch arguments.
 *  - restart:     pass --launch so the CLI starts Antigravity after patching
 *  - waitForPid:  wait for that process (the editor / extension host) to exit
 *  - stop:        stop remaining Antigravity / language_server / agy processes
 *                 (the extension asks for explicit confirmation first)
 */
function buildPatchArgs({ customPath, restart = false, waitForPid = 0, stop = false } = {}) {
  const args = ['--json', ...customPathArg(customPath)];
  if (waitForPid && waitForPid > 0) args.push('--wait-for', String(waitForPid));
  if (stop) args.push('--stop');
  if (restart) args.push('--launch');
  return args;
}

function buildRestoreArgs({ customPath, restart = false, waitForPid = 0, stop = false } = {}) {
  return ['--restore', ...buildPatchArgs({ customPath, restart, waitForPid, stop })];
}

function statusFromExit(code) {
  if (code === 0) return 'patched';
  if (code === 2) return 'stock';
  if (code === 3) return 'unsupported';
  return 'error';
}

function isAntigravity(appName, uriScheme) {
  const name = String(appName || '').toLowerCase();
  const scheme = String(uriScheme || '').toLowerCase();
  return name.includes('antigravity') || scheme.includes('antigravity');
}

function parseCliJson(stdout) {
  const trimmed = String(stdout || '').trim();
  if (trimmed.length === 0) return null;
  // --json prints exactly one object, but tolerate stray lines around it.
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1));
    if (typeof parsed.status !== 'string' || !Array.isArray(parsed.targets)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function statusLabel(status) {
  switch (status) {
    case 'patched': return 'patched';
    case 'stock': return 'not patched';
    case 'partial': return 'partially patched';
    case 'mixed': return 'mixed';
    case 'unsupported': return 'unsupported build';
    case 'missing': return 'not found';
    default: return 'error';
  }
}

function statusTooltip(result) {
  if (!result) return 'Antigravity Clean Patch: could not read status';
  const targets = Array.isArray(result.targets) ? result.targets : [];
  if (targets.length === 0) return 'Antigravity Clean Patch: language_server / agy not found';
  const lines = targets.map((target) => {
    const stock = [];
    for (const gate of target.gates || []) {
      for (const site of gate.sites || []) {
        if (site.state === 'stock') stock.push(`0x${Number(site.offset).toString(16)}`);
      }
    }
    const suffix = stock.length > 0 ? ` (stock at ${stock.join(', ')})` : '';
    return `${target.status}: ${target.path}${suffix}`;
  });
  return ['Antigravity Clean Patch', ...lines].join('\n');
}

/** Short summary of what an apply/restore run did, used in result messages. */
function summarizeResult(result) {
  const targets = Array.isArray(result.targets) ? result.targets : [];
  const changed = targets.filter((t) => t.changed).length;
  const already = targets.filter((t) => t.alreadyPatched || t.alreadyStock).length;
  const failed = targets.filter((t) => !t.changed && !t.alreadyPatched && !t.alreadyStock).length;
  return { changed, already, failed, total: targets.length };
}

module.exports = {
  buildCheckArgs,
  buildPatchArgs,
  buildRestoreArgs,
  isAntigravity,
  parseCliJson,
  statusFromExit,
  statusLabel,
  statusTooltip,
  summarizeResult,
};
