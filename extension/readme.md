# Antigravity Clean Patch (extension)

A small editor UI around the bundled `agpatch-clean` CLI. It works
in **Antigravity** (a VS Code fork) and in **VS Code** and compatible editors.

What it does **not** do:

- no bundled native executables - only the readable JavaScript sources of the
  CLI (`extension/agpatch/bin/agpatch.cjs`, `extension/agpatch/lib/*.cjs`);
- no Telegram, no external links, no browser, no telemetry, no network calls;
- no automatic changes: applying or restoring always requires an explicit
  modal confirmation.

> This only patches client-side checks. Google still verifies account, project
> and location on its servers for real API calls.

## Install

```bash
code --install-extension antigravity-clean-patch-1.0.0.vsix
```

Or **Extensions > ... > Install from VSIX...** and pick the file from `dist/`.

## Commands

| Command | What it does |
|---|---|
| `Antigravity Clean Patch: Apply Patch` | Closes Antigravity, patches `language_server` / `agy`, restarts it |
| `Antigravity Clean Patch: Check Status` | Read-only scan of the installed binaries |
| `Antigravity Clean Patch: Restore Original` | Restores the original binary from a verified stock `.orig` backup |
| `Antigravity Clean Patch: Show Log` | Shows the command output channel |

A status bar item shows `Antigravity: patched / not patched / unsupported build`.

## Settings

- `agpatchClean.path` - path to `language_server` / `agy` (or a directory).
  Empty = auto-detection of the standard install locations.
- `agpatchClean.autoCheck` - scan on editor start (default `true`).

## How applying works

- **Started from VS Code (or any non-Antigravity editor):** the extension runs
  the CLI with `--stop --launch` after you confirm. Antigravity is closed,
  patched and started again.
- **Started from inside Antigravity:** the editor cannot replace its own
  running backend binary. After you confirm, the extension starts a detached
  helper process (`--wait-for <pid> --stop [--launch]`), asks Antigravity to
  quit, and the helper continues once the editor is gone. Progress is written
  to `globalStorage/agpatch-clean.antigravity-clean-patch/agpatch.log`.

On Linux, if Antigravity is installed under `/usr/share` (owned by root), run
the CLI manually with `sudo`: `node agpatch/bin/agpatch.cjs --stop --path ...`.
On macOS the CLI ad-hoc re-signs the modified binary and app bundle.

## Build the VSIX

From the repository root:

```bash
node scripts/build-vsix.cjs
```

The script copies `bin/` and `lib/` into `extension/agpatch/`, generates the
manifest and writes `dist/antigravity-clean-patch-1.0.0.vsix` using only Node's
built-in `zlib` (no npm dependencies, no `vsce`).
