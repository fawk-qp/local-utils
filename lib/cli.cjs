'use strict';

const path = require('path');
const readline = require('readline');
const { fileURLToPath } = require('url');
const { check, patch, restore } = require('./core.cjs');
const {
  geminiCheck, geminiPatch, geminiRestore, validateProject,
} = require('./gemini.cjs');
const { formatBytes, listBackups } = require('./fileops.cjs');
const { matchingProcesses } = require('./processes.cjs');
const { openUrl, openFile, GITHUB_URL } = require('./browser.cjs');
const { writeThanksPage } = require('./thanks.cjs');

const VERSION = '1.0.0';

const EXIT_DOCS = `Exit codes:
  0  patched / success / already in the requested state
  1  error (not found, permission denied, file locked, no backup, ...)
  2  stock (--check: patch is available)
  3  unsupported build / layout (nothing was modified)
  4  post-write verification failed (previous file restored where possible)
  5  patched, but macOS ad-hoc re-signing failed
`;

function helpText(kind) {
  if (kind === 'gemini') {
    return `agpatch-clean ${VERSION} - Gemini CLI region-check patch

Usage:
  agpatch gemini [options]
  agpatch gemini --check
  agpatch gemini --restore

Options:
  --check          Scan only. 0 = patched, 2 = stock, 3 = unsupported, 1 = error
  --restore        Restore the newest stock .orig backup
  --path PATH      Package directory, bundle directory or a single JS file
  --project ID     Google Cloud project ID baked into the patch (optional)
  --dry-run, -n    Show what would change without writing anything
  --no-backup      Do not create .orig backups (not recommended)
  --json           Machine-readable result on stdout
  --quiet, -q      Minimal output
  -h, --help       Show this help
  -v, --version    Show version

Environment:
  GEMINI_CLI_PATCH_PATH     Same as --path
  GEMINI_CLI_PATCH_PROJECT  Project used at runtime (highest priority)
  GOOGLE_CLOUD_PROJECT      Standard Gemini CLI project variable

How it works:
  The patch replaces the client-side throwIneligibleOrProjectIdError(...) call
  in the bundled @google/gemini-cli JavaScript with a fallback project object
  and a /*gemini-cli-region-patch*/ marker. Google still checks the location
  on its servers for real model calls; this tool cannot fake that check.

${EXIT_DOCS}`;
  }
  return `agpatch-clean ${VERSION} - Antigravity / agy region-check patcher

Usage:
  agpatch [options]                 Patch (or complete a partial patch)
  agpatch                           Automatic mode (double-click / terminal)
  agpatch --interactive             Guided mode (asks before patch/restore)
  agpatch --check                   Scan only, never writes
  agpatch --restore                 Restore from a verified stock .orig backup
  agpatch --path FILE_OR_DIR ...    Use explicit target(s) instead of auto-discovery
  agpatch gemini [options]          Patch @google/gemini-cli instead (see "agpatch gemini --help")

Options:
  --check          Scan only. Exit 0 = patched, 2 = stock, 3 = unsupported, 1 = error
  --restore        Restore from the newest stock .orig backup next to the binary
  --path PATH      Target binary or directory; may be repeated. Skips auto-discovery
  --dry-run, -n    Analyse and plan only, never writes
  --stop           Stop Antigravity / language_server / agy before writing
  --no-stop        Never stop processes (default)
  --launch         Start Antigravity after a successful patch/restore
  --no-launch      Do not start anything (default)
  --wait-for X     Wait for PID or process name X to exit before patching
  --wait-timeout S Seconds to wait for --wait-for (default 120)
  --auto           Force automatic mode (stop, patch, start Antigravity, open thank-you page)
  --no-browser     Do not open the thank-you page after automatic patching
  --interactive    Force guided mode (asks before patch/restore)
  --no-interactive Disable automatic/guided mode
  --no-backup      Do not create .orig backups (not recommended, disables restore)
  --no-resign      Do not ad-hoc re-sign on macOS (the binary will likely not start)
  --json           Machine-readable result on stdout
  --quiet, -q      Minimal output
  --no-telegram    Accepted for compatibility; no Telegram integration
  -h, --help       Show this help
  -v, --version    Show version

Targets (auto-discovered when --path is not given):
  Windows: %LOCALAPPDATA%\\Programs\\antigravity\\resources\\bin\\language_server.exe
           %USERPROFILE%\\.gemini\\bin\\agy.exe, %LOCALAPPDATA%\\agy\\bin\\agy.exe
  macOS:   /Applications/Antigravity.app/Contents/Resources/bin/language_server
           ~/.gemini/bin/agy, ~/.local/bin/agy
  Linux:   /usr/share/antigravity/resources/bin/language_server
           ~/.gemini/bin/agy, ~/.local/bin/agy

How it works:
  The tool parses the Go symbol table (pclntab) of each binary, finds the named
  Go functions that contain the client-side region/eligibility checks, and
  rewrites only those instruction sequences. Every patch site is verified in
  memory, written atomically, and re-verified from disk. Stock bytes are saved
  as <file>.<size>-<stamp>.orig next to the binary (compatible with the old
  agpatch backups) and --restore validates the backup before using it.

  This only changes client-side checks. Google still verifies the account,
  project and location on its servers for real API calls; this tool does not
  and cannot bypass server-side restrictions. No network access, no telemetry,
  no Telegram. After a successful automatic patch a local thank-you page with
  GitHub links is opened in the default browser (disable with --no-browser or
  AGPATCH_NO_BROWSER=1).

${EXIT_DOCS}`;
}

class CliError extends Error {}

function parsePositiveInt(value, flag) {
  if (!/^\d+$/.test(String(value).trim()) || Number(value) <= 0) {
    throw new CliError(`${flag} requires a positive integer`);
  }
  return Number(value);
}

function parseArgs(argv) {
  let mode = 'binary';
  let args = argv.slice();
  if (args[0] === 'gemini' || args[0] === 'gemini-cli' || args[0] === 'gemini-cli-patch') {
    mode = 'gemini';
    args = args.slice(1);
  } else if (args[0] === 'help' && args[1]) {
    if (args[1] === 'gemini' || args[1] === 'gemini-cli') return { help: true, helpKind: 'gemini' };
    return { help: true, helpKind: 'binary' };
  }

  const opts = {
    mode,
    check: false,
    restore: false,
    dryRun: false,
    json: false,
    quiet: false,
    help: false,
    helpKind: mode,
    version: false,
    paths: [],
    backup: true,
    resign: true,
    stop: false,
    launch: false,
    waitFor: null,
    waitTimeout: 120,
    project: null,
    interactive: null,
    auto: false,
    noBrowser: false,
  };

  const takeValue = (i, flag, inlineValue) => {
    if (inlineValue !== undefined) return { value: inlineValue, next: i };
    if (i + 1 >= args.length) throw new CliError(`${flag} requires a value`);
    return { value: args[i + 1], next: i + 1 };
  };

  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const raw = args[i];
    if (raw === '--') {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (!raw.startsWith('-') || raw === '-') {
      positional.push(raw);
      continue;
    }
    const eq = raw.startsWith('--') ? raw.indexOf('=') : -1;
    const flag = eq > 0 ? raw.slice(0, eq) : raw;
    const inline = eq > 0 ? raw.slice(eq + 1) : undefined;

    switch (flag) {
      case '--check': opts.check = true; break;
      case '--restore': opts.restore = true; break;
      case '--dry-run': case '-n': opts.dryRun = true; break;
      case '--json': opts.json = true; break;
      case '--quiet': case '-q': opts.quiet = true; break;
      case '--help': case '-h': opts.help = true; break;
      case '--version': case '-v': opts.version = true; break;
      case '--no-backup': opts.backup = false; break;
      case '--no-resign': opts.resign = false; break;
      case '--stop': opts.stop = true; break;
      case '--no-stop': opts.stop = false; break;
      case '--launch': opts.launch = true; break;
      case '--no-launch': opts.launch = false; break;
      case '--interactive': opts.interactive = true; break;
      case '--no-interactive': opts.interactive = false; break;
      case '--auto': opts.auto = true; break;
      case '--no-browser': opts.noBrowser = true; break;
      case '--no-telegram': break; // always off in this tool
      case '--path': {
        const r = takeValue(i, flag, inline);
        if (!r.value) throw new CliError('--path requires a non-empty value');
        opts.paths.push(r.value);
        i = r.next;
        break;
      }
      case '--wait-for': {
        const r = takeValue(i, flag, inline);
        if (!r.value) throw new CliError('--wait-for requires a PID or process name');
        opts.waitFor = r.value;
        i = r.next;
        break;
      }
      case '--wait-timeout': {
        const r = takeValue(i, flag, inline);
        opts.waitTimeout = parsePositiveInt(r.value, '--wait-timeout');
        i = r.next;
        break;
      }
      case '--project': {
        const r = takeValue(i, flag, inline);
        const valid = validateProject(r.value);
        if (!valid) {
          throw new CliError(`"${String(r.value).trim()}" does not look like a project ID (lowercase letters, digits and hyphens, 6-30 chars)`);
        }
        opts.project = valid;
        i = r.next;
        break;
      }
      default:
        throw new CliError(`unknown option: ${raw} (use --help)`);
    }
  }

  if (positional.length > 0) {
    if (mode === 'gemini') {
      if (opts.paths.length > 0) throw new CliError('pass the Gemini CLI path either positionally or with --path, not both');
      if (positional.length > 1) throw new CliError(`unexpected extra arguments: ${positional.slice(1).join(' ')}`);
      opts.paths.push(positional[0]);
    } else {
      throw new CliError(`unexpected argument: ${positional[0]} (use --path to specify a target)`);
    }
  }

  if (opts.help) return opts;

  if (opts.check && opts.restore) throw new CliError('--check and --restore cannot be used together');

  if (mode === 'gemini') {
    if (opts.paths.length > 1) throw new CliError('gemini accepts a single --path');
    if (opts.stop) throw new CliError('--stop is only for Antigravity/agy binaries');
    if (opts.launch) throw new CliError('--launch is only for Antigravity/agy binaries');
    if (!opts.resign) throw new CliError('--no-resign is only for Antigravity/agy binaries');
    if (opts.waitFor) throw new CliError('--wait-for is only for Antigravity/agy binaries');
  } else {
    if (opts.project) throw new CliError('--project is only for "agpatch gemini"');
  }
  if (opts.interactive === true) {
    if (mode === 'gemini') throw new CliError('--interactive is only for Antigravity/agy binaries');
    const conflicting = [
      opts.auto && '--auto', opts.check && '--check', opts.restore && '--restore',
      opts.dryRun && '--dry-run', opts.json && '--json', opts.quiet && '--quiet',
      opts.stop && '--stop', opts.launch && '--launch', opts.waitFor && '--wait-for',
    ].filter(Boolean);
    if (conflicting.length > 0) {
      throw new CliError(`--interactive cannot be combined with ${conflicting.join(', ')}`);
    }
  }
  if (opts.auto) {
    if (mode === 'gemini') throw new CliError('--auto is only for Antigravity/agy binaries');
    const conflicting = [
      opts.interactive === true && '--interactive',
      opts.interactive === false && '--no-interactive',
      opts.check && '--check', opts.restore && '--restore', opts.dryRun && '--dry-run',
      opts.json && '--json', opts.quiet && '--quiet', opts.stop && '--stop',
      opts.launch && '--launch', opts.waitFor && '--wait-for',
    ].filter(Boolean);
    if (conflicting.length > 0) {
      throw new CliError(`--auto cannot be combined with ${conflicting.join(', ')}`);
    }
  }
  return opts;
}

function pad(text, width) {
  return String(text).padEnd(width);
}

function siteSummary(gates) {
  let count = 0;
  for (const g of gates || []) count += (g.sites || []).length;
  return count;
}

function renderBinary(result, opts) {
  const out = [];
  const targets = result.targets || [];
  if (result.command === 'check') {
    for (const t of targets) {
      if (!t.format) {
        out.push(`  ${pad(t.status, 12)}${t.path}${t.detail || t.error ? ` - ${t.detail || t.error}` : ''}`);
        continue;
      }
      const meta = `${t.format} ${t.arch}, ${formatBytes(t.size)}`;
      out.push(`  ${pad(t.status, 12)}${t.path}  [${meta}]`);
      for (const g of t.gates || []) {
        const sites = (g.sites || []).map((s) => `0x${s.offset.toString(16)}`).join(', ');
        out.push(`      ${pad(g.status, 12)}${g.title}${g.detail ? ` - ${g.detail}` : ''}${sites ? ` @ ${sites}` : ''}`);
      }
    }
    if (result.status === 'patched') out.push('Patched: all detected patch sites are already active.');
    else if (result.status === 'stock') out.push('Stock: the patch is available; run without --check to apply it.');
    else if (result.status === 'partial') out.push('Partial patch detected: run without --check to complete it.');
    else if (result.status === 'missing') out.push(result.error || 'No target binaries found.');
    else if (result.status === 'error') out.push(result.error || 'One or more targets could not be read.');
    else out.push('Unsupported build or layout: nothing can be patched safely.');
    return out.join('\n');
  }

  if (result.command === 'patch') {
    for (const t of targets) {
      const sites = siteSummary(t.gates);
      if (t.changed) {
        const hashes = t.hashBefore && t.hashAfter
          ? `, sha256 ${t.hashBefore.slice(0, 12)} -> ${t.hashAfter.slice(0, 12)}` : '';
        out.push(`  ${pad('patched', 12)}${t.path}  (${sites} active site(s)${hashes})`);
      } else if (t.alreadyPatched) {
        out.push(`  ${pad('patched', 12)}${t.path}  (already patched, nothing to do)`);
      } else if (t.planned) {
        out.push(`  ${pad('would patch', 12)}${t.path}  (dry run, nothing written)`);
      } else if (t.status === 'patched') {
        out.push(`  ${pad('patched', 12)}${t.path}  (already patched, nothing to do)`);
      } else {
        out.push(`  ${pad('failed', 12)}${t.path}  - ${t.error || t.detail || t.status}`);
      }
      if (t.backup) out.push(`      backup: ${t.backup}`);
      if (t.signError) out.push(`      warning: macOS re-signing failed: ${t.signError}`);
    }
    if (result.dryRun) {
      out.push('Dry run: no files were modified.');
    } else {
      const changed = targets.filter((t) => t.changed).length;
      const already = targets.filter((t) => t.alreadyPatched).length;
      const failed = targets.filter((t) => !t.changed && !t.alreadyPatched && !t.planned).length;
      if (failed === 0) out.push(`Done: ${changed} patched, ${already} already patched, 0 failed.`);
      else out.push(`Finished with errors: ${changed} patched, ${already} already patched, ${failed} failed.`);
    }
    if (result.error) out.push(`error: ${result.error}`);
    return out.join('\n');
  }

  if (result.command === 'restore') {
    for (const t of targets) {
      if (t.changed) {
        out.push(`  ${pad('restored', 12)}${t.path}  <- ${t.backup ? path.basename(t.backup) : 'backup'}`);
      } else if (t.alreadyStock) {
        out.push(`  ${pad('stock', 12)}${t.path}  (already stock, nothing to restore)`);
      } else if (t.planned) {
        out.push(`  ${pad('would restore', 12)}${t.path}  <- ${t.backup ? path.basename(t.backup) : 'backup'}  (dry run)`);
      } else if (t.status === 'stock') {
        out.push(`  ${pad('stock', 12)}${t.path}  (already stock, nothing to restore)`);
      } else {
        out.push(`  ${pad('failed', 12)}${t.path}  - ${t.error || t.detail || t.status}`);
      }
      if (t.signError) out.push(`      warning: macOS re-signing failed: ${t.signError}`);
    }
    if (result.dryRun) {
      out.push('Dry run: no files were modified.');
    } else {
      const restored = targets.filter((t) => t.restored).length;
      const already = targets.filter((t) => t.alreadyStock).length;
      const failed = targets.filter((t) => !t.restored && !t.alreadyStock && !t.planned).length;
      if (failed === 0) out.push(`Done: ${restored} restored, ${already} already stock, 0 failed.`);
      else out.push(`Finished with errors: ${restored} restored, ${already} already stock, ${failed} failed.`);
    }
    if (result.error) out.push(`error: ${result.error}`);
    return out.join('\n');
  }
  return '';
}

function renderGemini(result, opts) {
  const out = [];
  const files = result.files || [];
  if (result.command === 'check') {
    for (const f of files) out.push(`  ${pad(f.status, 12)}${f.path}  (${f.calls} call site(s))`);
    if (result.status === 'patched') out.push('Patched: the Gemini CLI region check is already replaced.');
    else if (result.status === 'stock') out.push('Stock: the patch is available; run without --check to apply it.');
    else if (result.status === 'missing') out.push(result.error || 'Gemini CLI package not found.');
    else if (result.status === 'error') out.push(result.error || 'One or more bundle files could not be read.');
    else out.push(result.detail || 'Unsupported bundle: the region check was not detected; nothing was modified.');
    return out.join('\n');
  }
  if (result.command === 'patch') {
    for (const f of files) {
      if (f.status === 'error') {
        out.push(`  ${pad('failed', 12)}${f.path}  - ${f.error || 'unknown error'}`);
      } else if (f.changed) {
        out.push(`  ${pad('patched', 12)}${f.path}  (${f.sitesPatched} site(s))`);
      } else if (f.planned) {
        out.push(`  ${pad('would patch', 12)}${f.path}  (${f.sitesToPatch} site(s), dry run)`);
      } else if (f.status === 'patched') {
        out.push(`  ${pad('patched', 12)}${f.path}  (already patched, nothing to do)`);
      }
      if (f.backup) out.push(`      backup: ${f.backup}`);
    }
    if (result.dryRun) {
      out.push('Dry run: no files were modified.');
    } else if (result.changed && result.ok) {
      if (result.project) out.push(`Fallback project: ${result.project}`);
      else {
        out.push('Fallback project: GOOGLE_CLOUD_PROJECT / GEMINI_CLI_PATCH_PROJECT, otherwise "region-patch".');
        out.push('For real API calls set a Google Cloud project with Code Assist enabled; Google still checks the location server-side.');
      }
      out.push(`Done: ${result.sites} site(s) in ${files.filter((f) => f.changed).length} file(s).`);
    } else if (result.alreadyPatched) {
      out.push('Already patched.');
    }
    if (result.error) out.push(`error: ${result.error}`);
    return out.join('\n');
  }
  if (result.command === 'restore') {
    for (const f of files) {
      if (f.changed) out.push(`  ${pad('restored', 12)}${f.path}  <- ${f.backup ? path.basename(f.backup) : 'backup'}`);
      else if (f.planned) out.push(`  ${pad('would restore', 12)}${f.path}  <- ${f.backup ? path.basename(f.backup) : 'backup'}  (dry run)`);
      else if (f.status === 'error') out.push(`  ${pad('failed', 12)}${f.path}  - ${f.error || 'unknown error'}`);
      else if (f.status === 'stock') out.push(`  ${pad('stock', 12)}${f.path}  (already stock)`);
    }
    if (result.alreadyStock) out.push('Already stock: nothing to restore.');
    else if (result.dryRun && result.ok) out.push('Dry run: no files were modified.');
    else if (result.ok) out.push(`Done: ${files.filter((f) => f.changed).length} file(s) restored.`);
    if (result.error) out.push(`error: ${result.error}`);
    return out.join('\n');
  }
  return '';
}

async function runInteractive(opts = {}) {
  const paths = opts.paths || [];
  const print = (line = '') => console.log(line);
  print(`agpatch-clean ${VERSION} - interactive mode`);
  print('');

  let current;
  try {
    current = check({ paths });
  } catch (err) {
    console.error(`agpatch-clean: ${err.message}`);
    return 1;
  }
  print(renderBinary(current, {}));
  print('');

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const iterator = rl[Symbol.asyncIterator]();
  const readLine = async (prompt) => {
    process.stdout.write(prompt);
    const { value, done } = await iterator.next();
    if (done) return null;
    return String(value).trim();
  };
  const waitForExit = async () => {
    print('');
    await readLine('Press Enter to exit...');
  };

  try {
    const targets = current.targets || [];
    const actionable = targets.filter((t) => ['stock', 'partial', 'patched'].includes(t.status));
    if (actionable.length === 0) {
      print('Nothing can be patched automatically on this machine.');
      print('Run "agpatch --help" for advanced options.');
      await waitForExit();
      return current.exitCode || 1;
    }

    const canPatch = targets.some((t) => t.status === 'stock' || t.status === 'partial');
    const canRestore = targets.some((t) =>
      (t.status === 'patched' || t.status === 'partial') && t.path && listBackups(t.path).length > 0);
    const kinds = [...new Set(actionable.map((t) => t.kind).filter((k) => k === 'language_server' || k === 'agy'))];
    let running = [];
    try { running = matchingProcesses(kinds); } catch { running = []; }

    let action = 'quit';
    let exitCode;

    if (canPatch) {
      if (running.length > 0) {
        print(`Running now: ${running.map((p) => `${p.name}#${p.pid}`).join(', ')}`);
        print('It will be stopped before patching.');
        print('');
      }
      const prompt = canRestore
        ? 'Choose [P]atch (Enter), [R]estore stock, or [Q]uit: '
        : 'Patch now? Press Enter to continue, or type N to cancel: ';
      const answer = await readLine(prompt);
      if (answer === null) {
        print('');
        print('Cancelled (no input).');
        exitCode = 0;
      } else {
        const a = answer.toLowerCase();
        if (a === '' || a === 'y' || a === 'yes' || a === 'p' || a === 'patch' || a === '1') action = 'patch';
        else if ((a === 'r' || a === 'restore' || a === '2') && canRestore) action = 'restore';
        else if (a === 'q' || a === 'n' || a === 'no' || a === '0') { action = 'quit'; exitCode = 0; }
        else {
          print(`Unknown choice: ${answer}`);
          exitCode = 1;
        }
      }
    } else if (canRestore) {
      if (running.length > 0) {
        print(`Running now: ${running.map((p) => `${p.name}#${p.pid}`).join(', ')}`);
        print('It will be stopped before restoring.');
        print('');
      }
      const answer = await readLine('The patch is already applied. Type R + Enter to restore the original file, or just Enter to exit: ');
      if (answer && ['r', 'restore'].includes(answer.toLowerCase())) action = 'restore';
      exitCode = 0;
    } else {
      print('The patch is already applied. Nothing to do.');
      exitCode = 0;
    }

    if (action === 'patch' || action === 'restore') {
      print('');
      const base = {
        paths,
        backup: true,
        noResign: false,
        dryRun: false,
        stop: true,
        launch: false,
        waitFor: null,
        waitTimeout: 120,
        log: (msg) => print(msg),
      };
      try {
        const result = action === 'patch' ? await patch(base) : await restore(base);
        result.version = VERSION;
        const text = renderBinary(result, {});
        if (text) print(text);
        exitCode = typeof result.exitCode === 'number' ? result.exitCode : result.ok ? 0 : 1;
      } catch (err) {
        console.error(`agpatch-clean: unexpected error: ${err && err.stack ? err.stack : err}`);
        exitCode = 1;
      }
    }

    await waitForExit();
    return exitCode === undefined ? 0 : exitCode;
  } finally {
    rl.close();
  }
}

function hasInteractiveTty() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

async function askLine(promptText) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await new Promise((resolve) => {
      let settled = false;
      const finish = (answer) => {
        if (settled) return;
        settled = true;
        rl.close();
        resolve(answer === null || answer === undefined ? null : String(answer).trim());
      };
      rl.question(promptText, finish);
      rl.once('close', () => finish(null));
    });
  } finally {
    rl.close();
  }
}

async function waitForEnter() {
  if (!hasInteractiveTty()) return;
  await askLine('Press Enter to exit...');
}

async function runAutomatic(opts = {}, deps = {}) {
  const paths = opts.paths || [];
  const print = deps.print || ((line = '') => console.log(line));
  const checkFn = deps.check || check;
  const patchFn = deps.patch || patch;
  const restoreFn = deps.restore || restore;
  const openBrowserFn = deps.openBrowser || ((target) => {
    if (typeof target === 'string' && /^file:/i.test(target)) {
      try { return openFile(fileURLToPath(target)); } catch { return false; }
    }
    return openUrl(target);
  });
  const createThanksPage = deps.createThanksPage || writeThanksPage;
  const waitForExitFn = deps.waitForExit || waitForEnter;
  const noBrowser = Boolean(opts.noBrowser) || process.env.AGPATCH_NO_BROWSER === '1';

  print(`agpatch-clean ${VERSION} - automatic mode`);
  print('');

  let current;
  try {
    current = checkFn({ paths });
  } catch (err) {
    console.error(`agpatch-clean: ${err.message}`);
    return 1;
  }
  print(renderBinary(current, {}));
  print('');

  const targets = current.targets || [];
  const canPatch = targets.some((t) => t.status === 'stock' || t.status === 'partial');
  if (!canPatch) {
    if (targets.length > 0 && targets.every((t) => t.status === 'patched')) {
      print('Already patched. Nothing to do.');
      const canRestore = targets.some((t) => t.path && listBackups(t.path).length > 0);
      const askRestore = deps.askRestore || (canRestore && hasInteractiveTty()
        ? () => askLine('Введите R и нажмите Enter, чтобы откатить патч, или просто Enter, чтобы выйти: ')
        : null);
      if (askRestore) {
        const answer = await askRestore();
        if (answer && ['r', 'restore', 'откат', 'откатить'].includes(answer.trim().toLowerCase())) {
          print('');
          let restoreResult;
          try {
            restoreResult = await restoreFn({
              paths,
              dryRun: false,
              stop: true,
              launch: true,
              waitFor: null,
              waitTimeout: 120,
              log: (msg) => print(msg),
            });
          } catch (err) {
            console.error(`agpatch-clean: unexpected error: ${err && err.stack ? err.stack : err}`);
            return 1;
          }
          restoreResult.version = VERSION;
          const restoreText = renderBinary(restoreResult, {});
          if (restoreText) print(restoreText);
          await waitForExitFn();
          return typeof restoreResult.exitCode === 'number' ? restoreResult.exitCode : restoreResult.ok ? 0 : 1;
        }
      }
      await waitForExitFn();
      return 0;
    }
    print('Nothing can be patched automatically on this machine.');
    print('Run "agpatch --help" for advanced options.');
    await waitForExitFn();
    return current.exitCode || 1;
  }

  print('Patching...');
  print('');
  let result;
  try {
    result = await patchFn({
      paths,
      backup: opts.backup !== false,
      noResign: opts.resign === false,
      dryRun: false,
      stop: true,
      launch: true,
      waitFor: null,
      waitTimeout: 120,
      log: (msg) => print(msg),
    });
  } catch (err) {
    console.error(`agpatch-clean: unexpected error: ${err && err.stack ? err.stack : err}`);
    return 1;
  }

  result.version = VERSION;
  const text = renderBinary(result, {});
  if (text) print(text);
  const exitCode = typeof result.exitCode === 'number' ? result.exitCode : result.ok ? 0 : 1;
  if (exitCode !== 0) {
    await waitForExitFn();
    return exitCode;
  }

  const changed = (result.targets || []).some((t) => t.changed);
  if (changed) {
    print('');
    print('If this helped, star the project on GitHub:');
    print(`  ${GITHUB_URL}`);
    if (!noBrowser) {
      let target = GITHUB_URL;
      try {
        const page = createThanksPage();
        if (page && page.url) target = page.url;
      } catch { /* fall back to opening the repository directly */ }
      const opened = openBrowserFn(target);
      if (opened) print('Opening the thank-you page in your default browser...');
      else print('Could not open the browser automatically; open the link above manually.');
    }
  }
  return exitCode;
}

async function run(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (err instanceof CliError) {
      console.error(`agpatch-clean: ${err.message}`);
      return 1;
    }
    throw err;
  }

  if (opts.help) {
    console.log(helpText(opts.helpKind || opts.mode));
    return 0;
  }
  if (opts.version) {
    console.log(`agpatch-clean ${VERSION}`);
    return 0;
  }

  const autoMode = opts.auto === true || (
    opts.interactive === null
    && argv.length === 0
    && hasInteractiveTty()
    && process.env.AGPATCH_NO_INTERACTIVE !== '1'
  );
  if (opts.interactive === true) {
    return runInteractive(opts);
  }
  if (autoMode) {
    return runAutomatic(opts);
  }

  const log = opts.quiet || opts.json ? () => {} : (msg) => console.log(msg);
  let result;
  try {
    if (opts.mode === 'gemini') {
      const base = { path: opts.paths[0] || null, backup: opts.backup, dryRun: opts.dryRun, project: opts.project, log };
      if (opts.check) result = geminiCheck(base);
      else if (opts.restore) result = geminiRestore(base);
      else result = geminiPatch(base);
    } else {
      const base = {
        paths: opts.paths,
        backup: opts.backup,
        noResign: !opts.resign,
        dryRun: opts.dryRun,
        stop: opts.stop,
        launch: opts.launch,
        waitFor: opts.waitFor,
        waitTimeout: opts.waitTimeout,
        log,
      };
      if (opts.check) result = check(base);
      else if (opts.restore) result = await restore(base);
      else result = await patch(base);
    }
  } catch (err) {
    console.error(`agpatch-clean: unexpected error: ${err && err.stack ? err.stack : err}`);
    return 1;
  }

  result.version = VERSION;
  if (opts.json) {
    console.log(JSON.stringify(result));
  } else if (!opts.quiet) {
    const text = opts.mode === 'gemini' ? renderGemini(result, opts) : renderBinary(result, opts);
    if (text) console.log(text);
  }
  return typeof result.exitCode === 'number' ? result.exitCode : result.ok ? 0 : 1;
}

module.exports = {
  run, runInteractive, runAutomatic, parseArgs, helpText, VERSION, CliError,
};
