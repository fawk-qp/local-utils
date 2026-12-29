'use strict';

/**
 * Antigravity Clean Patch - editor extension.
 *
 * A thin UI around the bundled pure-JavaScript agpatch CLI. It never opens
 * links, never phones home and never bundles native executables. File changes
 * only happen after an explicit modal confirmation, and only when the user
 * picks Apply or Restore.
 */

const vscode = require('vscode');
const core = require('./core');
const cli = require('./cli');

const CHECK_TIMEOUT_MS = 60_000;
const PATCH_TIMEOUT_MS = 10 * 60 * 1000;
const QUIT_DELAY_MS = 1000;

const STATUS_BAR = {
  patched: { text: '$(pass-filled) Antigravity: patched' },
  stock: { text: '$(warning) Antigravity: not patched', background: 'statusBarItem.warningBackground' },
  partial: { text: '$(warning) Antigravity: partially patched', background: 'statusBarItem.warningBackground' },
  mixed: { text: '$(warning) Antigravity: mixed', background: 'statusBarItem.warningBackground' },
  unsupported: { text: '$(error) Antigravity: unsupported build', background: 'statusBarItem.errorBackground' },
  missing: { text: '$(question) Antigravity: not found', background: 'statusBarItem.warningBackground' },
  error: { text: '$(error) Antigravity: error', background: 'statusBarItem.errorBackground' },
};

let extensionContext;
let output;
let statusBar;
let running = false;

function activate(context) {
  extensionContext = context;
  output = vscode.window.createOutputChannel('Antigravity Clean Patch');
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = 'agpatchClean.check';
  statusBar.text = '$(sync~spin) Antigravity: checking';
  statusBar.tooltip = 'Antigravity Clean Patch';
  statusBar.show();
  context.subscriptions.push(output, statusBar);

  register(context, 'agpatchClean.apply', apply);
  register(context, 'agpatchClean.check', async () => check(true));
  register(context, 'agpatchClean.restore', restore);
  register(context, 'agpatchClean.showLog', async () => { output.show(true); });

  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration('agpatchClean.path')) void check(false);
  }));

  const autoCheck = vscode.workspace.getConfiguration('agpatchClean').get('autoCheck', true);
  if (autoCheck) void check(false);
}

function deactivate() {
  // Everything is registered in context.subscriptions.
}

function register(context, id, handler) {
  context.subscriptions.push(vscode.commands.registerCommand(id, async () => {
    if (running) {
      void vscode.window.showInformationMessage('Antigravity Clean Patch: another operation is already running.');
      return undefined;
    }
    running = true;
    try {
      return await handler();
    } catch (error) {
      reportError(error);
      return undefined;
    } finally {
      running = false;
    }
  }));
}

async function check(showMessage) {
  try {
    statusBar.text = '$(sync~spin) Antigravity: checking';
    statusBar.backgroundColor = undefined;
    const result = await cli.runCli(cliHost(), core.buildCheckArgs(customPath()), CHECK_TIMEOUT_MS);
    const parsed = core.parseCliJson(result.stdout);
    const status = parsed && parsed.status ? parsed.status : core.statusFromExit(result.code);
    updateStatusBar(status, parsed);
    if (showMessage) showCheckMessage(status, parsed, result.code);
    return { status, result: parsed, code: result.code };
  } catch (error) {
    updateStatusBar('error', null);
    if (showMessage) reportError(error);
    else output.appendLine(`ERROR: ${messageOf(error)}`);
    return { status: 'error', result: null, code: 1 };
  }
}

function showCheckMessage(status, parsed, code) {
  switch (status) {
    case 'patched':
      void vscode.window.showInformationMessage('Antigravity: the region patch is already applied.');
      return;
    case 'stock':
      void vscode.window
        .showWarningMessage('Antigravity: the region patch is not applied.', 'Apply Patch')
        .then((choice) => {
          if (choice === 'Apply Patch') void apply();
        });
      return;
    case 'partial':
    case 'mixed':
      void vscode.window
        .showWarningMessage('Antigravity: the patch is only partially applied.', 'Apply Patch')
        .then((choice) => {
          if (choice === 'Apply Patch') void apply();
        });
      return;
    case 'unsupported': {
      const detail = parsed && parsed.targets
        ? parsed.targets.map((t) => t.detail).filter(Boolean).join('; ')
        : '';
      void vscode.window.showErrorMessage(
        `Antigravity: this build is not supported (the patch signature probably changed).${detail ? ` ${detail}` : ''} See the log.`,
      );
      return;
    }
    case 'missing':
      void vscode.window.showErrorMessage('Antigravity: language_server / agy was not found. Set agpatchClean.path in settings.');
      return;
    default:
      void vscode.window.showErrorMessage(`Antigravity: could not check the patch (exit ${code}). See the log.`);
  }
}

async function apply() {
  const outcome = await check(false);
  if (outcome.status === 'patched') {
    void vscode.window.showInformationMessage('Antigravity: already patched.');
    return;
  }
  if (outcome.status !== 'stock' && outcome.status !== 'partial' && outcome.status !== 'mixed') {
    void vscode.window.showErrorMessage(`Antigravity: cannot patch (${core.statusLabel(outcome.status)}). See the log.`);
    return;
  }
  await runFileOperation({
    insidePrompt: 'Antigravity will close, apply the region patch and reopen. Continue?',
    outsidePrompt: 'Antigravity will be closed, patched and started again. Continue?',
    restartChoice: 'Patch and restart',
    onlyChoice: 'Patch only',
    insideStartMessage: (restart) => (restart
      ? 'Antigravity will close, apply the patch and reopen.'
      : 'Antigravity will close and apply the patch. Start it again when ready.'),
    buildArgs: (restart, waitForPid) => core.buildPatchArgs({
      customPath: customPath(), restart, waitForPid, stop: true,
    }),
    describeResult: (result, restart) => {
      if (result.code === 0) {
        return {
          kind: 'info',
          text: restart
            ? 'Antigravity: patched. Antigravity is starting.'
            : 'Antigravity: patched. Start Antigravity when ready.',
        };
      }
      if (result.code === 5) {
        return { kind: 'warning', text: 'Antigravity: patched, but macOS re-signing failed. See the log.' };
      }
      return { kind: 'error', text: `Antigravity: patch failed (exit ${result.code}). See the log.` };
    },
  });
}

async function restore() {
  const outcome = await check(false);
  if (outcome.status === 'stock') {
    void vscode.window.showInformationMessage('Antigravity: the original file is already in place.');
    return;
  }
  if (outcome.status === 'missing') {
    void vscode.window.showErrorMessage('Antigravity: language_server / agy was not found. Set agpatchClean.path in settings.');
    return;
  }
  await runFileOperation({
    insidePrompt: 'Restore the original language_server from a verified stock backup? Antigravity will close and reopen.',
    outsidePrompt: 'Restore the original language_server from a verified stock backup and restart Antigravity?',
    restartChoice: 'Restore and restart',
    onlyChoice: 'Restore only',
    insideStartMessage: (restart) => (restart
      ? 'Antigravity will close, restore the original file and reopen.'
      : 'Antigravity will close and restore the original file.'),
    buildArgs: (restart, waitForPid) => core.buildRestoreArgs({
      customPath: customPath(), restart, waitForPid, stop: true,
    }),
    describeResult: (result, restart) => {
      if (result.code === 0 || result.code === 5) {
        const warn = result.code === 5 ? ' (macOS re-signing failed, see the log)' : '';
        return {
          kind: result.code === 5 ? 'warning' : 'info',
          text: restart
            ? `Antigravity: original restored. Antigravity is starting.${warn}`
            : `Antigravity: original restored.${warn}`,
        };
      }
      if (result.code === 3) {
        return { kind: 'error', text: 'Antigravity: refusing to restore over an unrecognised build. See the log.' };
      }
      return { kind: 'error', text: `Antigravity: restore failed (exit ${result.code}). See the log.` };
    },
  });
}

async function runFileOperation(operation) {
  const inside = core.isAntigravity(vscode.env.appName, vscode.env.uriScheme);
  const choice = await vscode.window.showWarningMessage(
    inside ? operation.insidePrompt : operation.outsidePrompt,
    { modal: true },
    operation.restartChoice,
    operation.onlyChoice,
  );
  if (!choice) return;
  const restart = choice === operation.restartChoice;

  if (inside) {
    // The editor must exit before the binary can be replaced, so hand the
    // work to a detached helper that waits for this process and continues.
    const args = operation.buildArgs(restart, process.pid);
    let info;
    try {
      info = cli.spawnDetachedCli(cliHost(), args, extensionContext.globalStorageUri.fsPath);
    } catch (error) {
      reportError(error);
      return;
    }
    output.appendLine(`detached helper pid=${info.pid}, log=${info.stdoutLog}`);
    void vscode.window.showInformationMessage(operation.insideStartMessage(restart));
    setTimeout(() => { void quitEditor(); }, QUIT_DELAY_MS);
    return;
  }

  const result = await cli.runCli(cliHost(), operation.buildArgs(restart, 0), PATCH_TIMEOUT_MS);
  showNotice(operation.describeResult(result, restart));
  await check(false);
}

function showNotice(notice) {
  if (notice.kind === 'info') void vscode.window.showInformationMessage(notice.text);
  else if (notice.kind === 'warning') void vscode.window.showWarningMessage(notice.text);
  else void vscode.window.showErrorMessage(notice.text);
}

async function quitEditor() {
  try {
    await vscode.commands.executeCommand('workbench.action.quit');
  } catch {
    void vscode.window.showWarningMessage('Antigravity Clean Patch: close Antigravity to finish patching.');
  }
}

function cliHost() {
  return {
    extensionPath: extensionContext.extensionPath,
    log: (line) => output.appendLine(line),
  };
}

function customPath() {
  return String(vscode.workspace.getConfiguration('agpatchClean').get('path', '') || '').trim();
}

function updateStatusBar(status, result) {
  const presentation = STATUS_BAR[status] || STATUS_BAR.error;
  statusBar.text = presentation.text;
  statusBar.backgroundColor = presentation.background
    ? new vscode.ThemeColor(presentation.background)
    : undefined;
  statusBar.tooltip = core.statusTooltip(result);
}

function reportError(error) {
  const message = messageOf(error);
  output.appendLine(`ERROR: ${message}`);
  output.show(true);
  void vscode.window.showErrorMessage(`Antigravity Clean Patch: ${message}`);
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

module.exports = { activate, deactivate };
