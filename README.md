# agpatch-clean

[![Build, test and release](https://github.com/fawk-qp/local-utils/actions/workflows/ci-release.yml/badge.svg)](https://github.com/fawk-qp/local-utils/actions/workflows/ci-release.yml)
[![Latest release](https://img.shields.io/github/v/release/fawk-qp/local-utils)](https://github.com/fawk-qp/local-utils/releases/latest)

Patcher for the client-side region check in **Antigravity** (`language_server`,
`agy`) and **@google/gemini-cli**.

Written in plain JavaScript (Node.js `>= 18`, no npm dependencies). The optional
`agpatch.exe` is built from the same sources with Node's built-in SEA builder
(`scripts/build-exe.cjs`). There is no network code and no telemetry; files are
changed only after checking the Go function layout of every patch site. After a
successful automatic patch a local thank-you page with links to the project on
GitHub is opened in the default browser (can be disabled with `--no-browser`).

> This tool only changes client-side checks. Google still verifies the account,
> project and location on its servers for real API calls; nothing here bypasses
> server-side restrictions. Not affiliated with Google. Use at your own risk.

---

## Download and run (Windows)

Latest release: **https://github.com/fawk-qp/local-utils/releases/latest**

1. Download `agpatch.exe` from the [Releases](https://github.com/fawk-qp/local-utils/releases/latest)
   page (or build it from source, see below).
2. Optional: compare its SHA-256 with `SHA256SUMS.txt` from the same release.
3. Double-click `agpatch.exe`. It starts in **automatic mode**:
   - shows the current state of the Antigravity binary (stock / patched / unsupported);
   - on a stock install, closes Antigravity if it is running, applies the patch,
     starts Antigravity again and opens a local thank-you page with links to the
     project on GitHub in the default browser;
   - if the binary is already patched, the same window offers to restore the
     original Google-signed binary (type **R** and press Enter, or just Enter to
     exit);
   - if the binary is unsupported, nothing is changed and the window stays open
     (`Press Enter to exit...`) so the result can be read.
4. For manual control use the command line: `--interactive` starts guided mode
   (press **Enter** to patch, **R** + Enter to restore the original Google-signed
   binary from the verified `.orig` backup), and `--no-browser` disables the
   thank-you page.

Windows SmartScreen may warn about an unknown publisher because the executable
is not code-signed. Choose **More info -> Run anyway** (or build the exe
yourself from the source). `agpatch.exe` embeds Node.js, contains no network
code, and needs no Node.js installation for binary patching.

## Command line

Run from the repository root:

```powershell
# Standalone Windows executable (embedded Node runtime, nothing else to install)
.\agpatch.exe                    # automatic mode: stop, patch, start, open thank-you page
.\agpatch.exe --no-browser       # same, without opening the thank-you page
.\agpatch.exe --check            # scan only: exit 2 = stock, 0 = already patched
.\agpatch.exe --dry-run          # show what would change
.\agpatch.exe --stop             # stop Antigravity/language_server/agy, then patch
.\agpatch.exe --restore          # restore from the verified stock .orig backup
.\agpatch.exe --interactive      # guided mode (asks before patch/restore)
.\agpatch.exe gemini --check     # Gemini CLI instead

# Source launchers (require Node.js in PATH; identical behaviour)
.\agpatch.cmd --check
node bin\agpatch.cjs --check
```

In a terminal, running `agpatch.exe` with no arguments starts automatic mode;
pass `--no-interactive` (or any action flag) for the plain scripting behaviour.
`--interactive` starts guided mode instead. `agpatch.exe gemini` additionally
needs a real `node.exe` on `PATH` (or set `AGPATCH_NODE=C:\path\to\node.exe`)
for the `node --check` syntax verification, because Gemini CLI itself is a
Node.js application.

```bash
# macOS / Linux
./agpatch.sh --check
./agpatch.sh --stop
./agpatch.sh --restore
./agpatch.sh gemini --check
```

Or directly: `node bin/agpatch.cjs [options]`, or `npm link` to get an
`agpatch` command. `node bin/agpatch.cjs --help` lists everything.

Automatic mode stops Antigravity if it is running, patches the binary, starts
Antigravity again and opens a local thank-you page with GitHub links. Outside automatic mode
(and unless `--stop` / `--launch` are passed), the CLI never stops running
processes and never launches the application. Auto-discovery looks in the
standard Antigravity / agy install locations; `--path FILE_OR_DIR` (editable,
repeatable) selects explicit targets and skips auto-discovery.

## Build from source

Requirements: Node.js `>= 18` to run the CLI; Node.js `>= 25.5` on Windows to
build the standalone executable (the built exe embeds its own Node.js runtime).

```powershell
node scripts/build-vsix.cjs      # rebuilds dist/antigravity-clean-patch-1.0.0.vsix + extension/agpatch/
node scripts/build-exe.cjs       # bundles bin/ + lib/ into agpatch.exe via Node SEA + embeds assets/agpatch.ico
node --test test/                # run the test suite
```

To change the application icon, edit `scripts/make-icon.ps1` and run
`pwsh -NoProfile -File scripts/make-icon.ps1` to regenerate `assets/agpatch.ico`
(multi-size PNG entries from `16` to `256` px, using simplified bold geometry
for `16`/`24`/`32` px) and `assets/icon.png`. `scripts/embed-icon.cjs` replaces
the PE icon resources in place without any external tools.

`agpatch.exe` and `dist/` are build outputs and are ignored by git; published
releases attach them automatically (see "Publishing a release").

## Exit codes

| Code | Meaning |
|---|---|
| `0` | patched / restored / already in the requested state |
| `1` | error (not found, permission denied, file locked, no backup, bad arguments) |
| `2` | `--check`: stock, the patch is available |
| `3` | unsupported build or layout; nothing was modified |
| `4` | post-write verification failed (original file restored where possible) |
| `5` | patched, but macOS ad-hoc re-signing failed |

## What gets patched

### Antigravity `language_server` (and `agy`)

The tool parses the binary container (PE, ELF, 64-bit Mach-O), locates the Go
`pclntab` symbol table (Go 1.20+ format) and looks up functions by their exact
Go symbol name. Sites are byte patterns **inside** those functions:

| Gate | Go symbol | Severity | x64 change |
|---|---|---|---|
| `unified-login-off` | `authclient.unifiedLoginEnabled` | present-required (if the function exists) | function entry -> `xor eax,eax; ret` (3 bytes; `mov w0,#0; ret` on ARM64) |
| `personal-auth-valid` | `authclient.(*PersonalAuthValidator).Validate` | required | inside the function: `cmp byte [reg+8],0; je` -> `mov byte [reg+8],1; nop; nop` (6 bytes) |
| `enterprise-onboarding-valid` | `authclient.checkEnterpriseOnboarding` | optional | the same `hasValidAuth` pattern, if present in the build |
| `handle-auth-result-eligibility` | `backend.(*ServerBackend).handleAuthResult.func1` | present-required (if the function exists) | `cmp byte [rcx+8],0; jne good` -> `mov byte [rcx+8],1; jmp good; nop` (10 bytes) |

On a stock `language_server 2.43.1` Windows x64 build only the first two gates
are active; the optional two do not exist in that build and are reported as
`absent`. The `agy` kind gets the same four gates plus best-effort extras (see
below); the `language_server` kind never applies the `agy` extras, keeping the
patch minimal.

The ARM64 variants decode `ldrb`/`tbz`/`strb`/`movz` register fields instead of
hard-coding a single instruction word (`hasValidAuth` becomes
`mov wT,#1; strb wT,[xR,#8]`; `handleAuthResult` becomes `mov wT,#1`).

### `agy` extras (best-effort, x64 only)

Applied only when the named function exists and contains **exactly one** exact
stock (or already-patched) byte sequence; otherwise the gate is `skipped`:

| Gate | Symbol | Stock signal -> patch |
|---|---|---|
| `agy-unified-plan-free` | `authclient.unifiedLoginFlow.usesLoginPlanSelection` | `mov eax,1; ret` -> `xor eax,eax; nop*3; ret` |
| `agy-unified-plan-method-free` | `authclient.(*unifiedLoginFlow).usesLoginPlanSelection` | `mov eax,1; pop rbp; ret` (located after the prologue) -> `xor eax,eax; pop rbp; ret; nop*3` |
| `agy-check-free-tier` | `authclient.checkFreeTierEligibility` | function prologue `lea r12,[rsp-0x98]` -> `xor eax,eax; ret; nop*5` |
| `agy-validate-consumer-plan` | `authclient.ValidateConsumerPlan` | `test rax,rax; je +0x86` -> `test rax,rax; jmp +0x87; nop` |
| `agy-has-eligibility-block` | `store.(*Store).HasEligibilityBlock` | `test rax,rax; je +0x1f` -> `xor eax,eax; ret; nop*2` |
| `agy-should-start-unified-plan` | `store.(*Store).ShouldStartUnifiedPlanSelection` | `test rax,rax; je +0x34` -> `xor eax,eax; ret; nop*2` |

### Gemini CLI (`agpatch gemini`)

Keeps compatibility with the original `gemini-cli-patch.cjs`: the same marker
`/*gemini-cli-region-patch*/`, the same replacement of
`throwIneligibleOrProjectIdError(x);` with

```js
return { projectId: <expr>, userTier: "standard-tier", userTierName: "Standard", hasOnboardedPreviously: true }; /*gemini-cli-region-patch*/
```

where `<expr>` is
`process.env["GEMINI_CLI_PATCH_PROJECT"] || process.env["GOOGLE_CLOUD_PROJECT"] || process.env["GOOGLE_CLOUD_PROJECT_ID"] || "region-patch"`
(the last fallback can be baked in with `--project <gcp-project-id>`).
Bundles patched by either tool are recognised; `--restore` uses the same
`<file>.<size>-<UTC-stamp>.orig` backups.

## How it stays safe

1. **No blind search-and-replace.** Every site is tied to a Go function found
   through `pclntab`. A site must match the stock pattern *or* the expected
   patched pattern **exactly once** inside that function. Zero matches ->
   `unsupported`/`skipped`; several matches -> `unsupported`/`skipped`.
2. **Required gates block patching.** If `PersonalAuthValidator.Validate` is
   missing, ambiguous or has no known `hasValidAuth` check, nothing is written.
   Optional / best-effort gates never block and are reported as `absent` or
   `skipped`.
3. **In-memory verification first.** The patched image is re-analysed in memory
   and must report `patched` before anything is written to disk.
4. **Backup next to the binary.** Stock bytes are written to
   `<file>.<size>-<YYYYMMDD-HHMMSS>.orig` (UTC timestamp of the binary's mtime,
   the same convention as the original agpatch). An existing backup is never
   overwritten; a differing backup gets a `-1`, `-2`, ... suffix.
5. **Atomic write.** The new image is written to a temporary file in the same
   directory, `fsync`ed, then renamed over the binary. On Windows the tool
   first checks whether a running process locks the file and fails with a clear
   error and a hint to close Antigravity or use `--stop`.
6. **Post-write verification.** The file is re-read from disk and must analyse
   as `patched`; otherwise the original bytes are written back and the exit
   code is `4`.
7. **Safe restore.** `--restore` only accepts a backup that itself analyses as
   a valid **stock** build of the same format/kind; newer invalid backups are
   skipped with a reason, an already-stock binary is left alone, and an
   unrecognised current binary is never overwritten (exit `3`).
8. **Idempotent.** Patching an already patched binary (or a partial patch)
   only writes the still-stock sites; a second run creates no new backup.
9. **Partial patches are completed.** If one site is already patched and
   another is stock, the status is `partial`; patch writes only the stock site,
   `--check` exits `3`.

Backups compatible with the original tool mean `--restore` can also restore a
binary that was patched by the old agpatch, and vice versa.

## CLI reference (`agpatch [options]`)

| Option | Description |
|---|---|
| `--check` | Scan only (read-only). Exit 0 patched, 2 stock, 3 unsupported, 1 error |
| `--restore` | Restore from the newest verified stock `.orig` backup |
| `--path PATH` | Target file or directory; repeatable; skips auto-discovery |
| `--dry-run`, `-n` | Analyse and plan; writes nothing |
| `--stop` | Stop Antigravity / `language_server` / `agy` processes before writing |
| `--no-stop` | Never stop processes (default) |
| `--launch` | Start Antigravity after a successful patch/restore |
| `--no-launch` | Do not start anything (default) |
| `--auto` | Automatic mode: stop Antigravity if running, patch, start it again, open thank-you page |
| `--no-browser` | Do not open the thank-you page after automatic patching (`AGPATCH_NO_BROWSER=1`) |
| `--interactive` | Guided mode: asks before patch/restore |
| `--no-interactive` | Disable automatic/guided mode |
| `--wait-for PID\|NAME` | Wait for a PID or process name to exit before patching |
| `--wait-timeout S` | Seconds to wait for `--wait-for` (default 120) |
| `--no-backup` | Do not create `.orig` backups (disables restore; not recommended) |
| `--no-resign` | Skip macOS ad-hoc re-signing |
| `--json` | Machine-readable single JSON object on stdout |
| `--quiet`, `-q` | No human-readable output (exit code and `--json` still work) |
| `--no-telegram` | Accepted for compatibility; no-op |
| `-h`, `--help` / `-v`, `--version` | Help / version |

`--check` and `--restore` are mutually exclusive. Directories passed to
`--path` are scanned for `language_server`, `language_server.<platform>...`,
`agy` binaries in standard relative locations, or recursively (depth 5, max
25 targets, skipping `node_modules`, `.git`, caches).

JSON results always contain `command`, `ok`, `status`, `exitCode`, `version`
and `targets[]`; patch/restore targets carry `changed`, `backup`,
`hashBefore`/`hashAfter`, `gates[]` (with `sites[]` offsets and `state`), and
`error` on failure.

## Running processes

- Automatic mode (double-click / `--auto`) stops matching processes when a
  target needs to be written, patches the binary, starts Antigravity again and
  opens a local thank-you page with GitHub links. `--no-browser` or
  `AGPATCH_NO_BROWSER=1` skips the browser.
- Outside automatic mode the default is safe: if `language_server` is running
  and holds the file, the patch fails with a clear message and changes nothing.
- `--stop` explicitly kills matching processes (`Antigravity.exe`,
  `language_server*.exe`, `agy.exe`, case-insensitive; Unix equivalents) -
  only when at least one target actually needs to be written. The current
  process is never killed.
- `--wait-for <pid|name>` waits until that process exits (useful in scripts
  and used by the editor extension when it applies the patch from inside
  Antigravity), then proceeds.

## Gemini CLI

```bash
node bin/agpatch.cjs gemini --check
node bin/agpatch.cjs gemini
node bin/agpatch.cjs gemini --project my-gcp-project-123
node bin/agpatch.cjs gemini --restore
node bin/agpatch.cjs gemini --path /path/to/node_modules/@google/gemini-cli
```

- Package discovery: `--path` (or positional path, or `GEMINI_CLI_PATCH_PATH`),
  otherwise `npm root -g`, `%APPDATA%\npm`, `%LOCALAPPDATA%\npm`, standard Unix
  prefixes and other common global locations.
- Patches the relevant `.js`/`.mjs`/`.cjs` files under the package's `bundle/`
  directory (or the given single file).
- Every write is first checked with `node --check` on a temporary file with the
  same extension (so ESM bundles are validated as modules), then renamed into
  place; on a failed check the target is left untouched and temp files are
  removed.
- Backups: `<file>.<size>-<stamp>.orig`; restore validates that the backup has
  no remaining `throwIneligibleOrProjectIdError` calls (and passes the syntax
  check), skipping invalid backups.
- Exit codes are the same as the binary mode (`0/2/3/1`).
- `--project` accepts Google Cloud project IDs matching
  `[a-z][a-z0-9-]{4,28}[a-z0-9]`.

## Editor extension

`extension/` is a thin VS Code / Antigravity extension around the same CLI and
the built VSIX is `dist/antigravity-clean-patch-1.0.0.vsix` (~54 KB):

```bash
code --install-extension dist/antigravity-clean-patch-1.0.0.vsix
```

- Commands: **Apply Patch**, **Check Status**, **Restore Original**, **Show Log**.
- Settings: `agpatchClean.path`, `agpatchClean.autoCheck`.
- The VSIX contains **only source files**: the extension code plus
  `agpatch/bin/agpatch.cjs` and `agpatch/lib/*.cjs`. It spawns the CLI with
  Electron's built-in Node runtime (`ELECTRON_RUN_AS_NODE=1`) - no native
  binaries are bundled.
- No Telegram command, no `openExternal`, no links, no telemetry.
- Applying or restoring always shows a modal confirmation. From inside
  Antigravity the extension starts a detached helper that waits for the editor
  to exit (`--wait-for <pid> --stop [--launch]`), logs to globalStorage
  (`agpatch.log`), and asks the editor to quit; from VS Code it runs the CLI
  directly with `--stop [--launch]`.
- Rebuild after changing `lib/`: `node scripts/build-vsix.cjs` (syncs
  `extension/agpatch/` from `bin/` + `lib/`, regenerates the manifest and the
  ZIP with Node's built-in `zlib`; no `vsce`/npm needed).

## Tests

```bash
node --test test/        # or: npm test
```

65 tests, no dependencies:

- `test/binary.test.cjs` - synthetic PE/ELF/Mach-O binaries with a real Go
  pclntab for x64 and ARM64; every gate, optional-gate handling, ambiguity
  refusal, partial patches, file-level backup/patch/restore, restore safety.
- `test/cli.test.cjs` - argument parsing, help, JSON shape, exit codes,
  `--dry-run`, `--no-backup`, `--wait-for` timeout, process-name matching.
- `test/interactive.test.cjs` - guided mode: patch on Enter, cancel/
  unknown choice/EOF never write, restore on R + Enter, flag validation.
- `test/auto.test.cjs` - automatic mode: no-prompt patch, stop + launch
  request, already-patched restore prompt (R + Enter), thank-you page opens
  only after a change, local page contents and links, browser opt-out,
  URL/file validation, running process shutdown, flag validation.
- `test/icon.test.cjs` - multi-size icon file and PE icon resources in
  `agpatch.exe` (other resources such as the SEA blob stay intact).
- `test/gemini.test.cjs` - discovery, check/patch/restore, `--project`,
  `.mjs`, multi-file mixed states, syntax-error rollback, CLI integration.
- `test/targets.test.cjs` - target classification and `--path` resolution.
- `test/extension.test.cjs` - extension helpers, bundled CLI copy consistency,
  running the bundled CLI and detached helper, VSIX archive structure/CRC.
- `test/exe.test.cjs` - optional (Windows + built `agpatch.exe`): standalone
  version/help, exit codes, and the Gemini check/patch/restore lifecycle.
- `test/real-binary.test.cjs` - optional: runs check/patch/restore on a
  temporary copy of an installed stock `language_server` backup if one is
  found; skipped otherwise.

`test/exe.test.cjs` and the VSIX archive test skip themselves when their build
artifact has not been generated; the GitHub Actions workflow builds the VSIX
and `agpatch.exe` before running the suite, so all 65 tests run there.

## Verification

Tested on a real binary (Windows x64, Node 26.15.1):

- `language_server.exe` **2.43.1** (stock SHA-256
  `4983d9bd...152674`, 256,059,616 bytes): `--check` -> `stock` (exit 2),
  `--dry-run` writes nothing, patch -> `patched` (exit 0), the resulting file
  is **byte-identical to the binary produced by the original patcher**
  (SHA-256 `91e8dca6...5483ee`, exactly 8 differing bytes at two sites:
  `authclient.unifiedLoginEnabled` and `PersonalAuthValidator.Validate`),
  second patch is a no-op, `--restore` returns byte-identical stock (exit 0),
  `--check` after restore -> `stock` (exit 2). On this build the optional
  `checkEnterpriseOnboarding` and `handleAuthResult.func1` gates are `absent`.

Covered only by synthetic fixtures so far:

- **ARM64** gates (Windows ARM64, macOS arm64, Linux arm64) and non-Windows
  containers: the matchers were written from the instruction encodings and
  validated on synthetic Mach-O/ELF/PE images, not on a real release.
- **`agy` extras**: the stock signals were taken from public agy patch
  signatures; no real `agy` binary was available here to confirm which gates
  are active. On a `language_server` binary the `agy` extras are never used.
- **macOS ad-hoc re-signing** (`codesign --force --sign -` + bundle resign +
  `xattr -dr com.apple.quarantine`): code path exists, cannot run on Windows.
- **Linux** auto-discovery paths.
- **Gemini CLI** was tested on synthetic ESM package layouts, not against a
  real installed `@google/gemini-cli` bundle.
- **Extension**: helpers, bundled CLI spawn and VSIX archive are tested; the
  extension was not clicked through inside a running Antigravity window here.

## Limitations

- Client-side only: Google still enforces account/project/location rules on
  its servers for real model calls. Some models may remain unavailable.
- Antigravity updates replace `language_server.exe` and undo the patch; run
  `--check` and patch again after an update.
- Modifying signed binaries invalidates signatures. On macOS the tool
  re-signs ad-hoc (exit code `5` if that fails); expect Gatekeeper prompts.
- If a future build changes function names or instruction patterns, the tool
  reports `unsupported` / `skipped` and writes nothing rather than guessing.
- Antigravity is installed per-user normally; if it lives in a protected
  directory, run the CLI with appropriate rights (e.g. `sudo` on Linux/macOS).

## Differences from `agpatch-all-1.2.0`

- The original `agpatch-*` files are compiled binaries without source; the
  Windows executable reports version 1.4.4 and references a Telegram channel
  (`t.me/movtobase`).
- The original VSIX (~16 MB, publisher `movtobase`) bundles five platform
  executables and an "Open Telegram Channel" command.
- `gemini-cli-patch.cjs` is readable JavaScript and is used as the compatibility
  reference for the Gemini patch.

This version keeps the same patch sites, Gemini marker and backup format, but
is readable JavaScript (~130 KB CLI plus ~19 KB extension). `agpatch.exe` is
built from the same sources with `node --build-sea`, with an embedded
application icon (`assets/agpatch.ico`), without Telegram or network code.
Automatic mode stops Antigravity if needed, restarts it after patching and
opens a local thank-you page with GitHub links; plain CLI commands touch
processes only with explicit flags. Every write is verified with rollback.

## Publishing a release

The repository ships with `.github/workflows/ci-release.yml`. On every push
and pull request it builds the VSIX and `agpatch.exe`, runs the full test
suite and uploads the artifacts. Pushing a `v*` tag creates or updates a GitHub
Release with `agpatch.exe`, `antigravity-clean-patch-<version>.vsix` and
`SHA256SUMS.txt`:

```bash
git tag v1.0.0
git push origin v1.0.0
```

## Layout

```
local-utils/
  bin/agpatch.cjs           CLI entry point
  lib/
    go-symbols.cjs          PE/ELF/Mach-O + Go pclntab parser
    gates.cjs               patch-site matchers and gates (x64 + ARM64)
    binary-target.cjs       analyse / patch / restore one binary
    core.cjs                check / patch / restore orchestration
    gemini.cjs              Gemini CLI patch logic
    targets.cjs             auto-discovery and --path resolution
    processes.cjs           process listing / stop / wait (automatic mode, --stop, --wait-for)
    signing.cjs             macOS ad-hoc re-signing
    fileops.cjs             backups, atomic writes, hashing
    cli.cjs                 argument parsing, automatic/guided modes and output
    browser.cjs             opens URLs and local pages in the default browser
    thanks.cjs              local thank-you page HTML with GitHub links
  extension/                editor extension (plain JS, no build step)
  assets/agpatch.ico        multi-size application icon (source: scripts/make-icon.ps1)
  assets/icon.png           256px icon preview
  scripts/build-vsix.cjs    dependency-free VSIX packer
  scripts/build-exe.cjs     dependency-free SEA bundler for agpatch.exe
  scripts/embed-icon.cjs    in-place PE icon resource replacer
  scripts/make-icon.ps1     icon generator (Windows, System.Drawing)
  test/                     node --test suite (synthetic + optional exe/real binary)
  .github/workflows/        CI + automatic GitHub Release on v* tags
  CHANGELOG.md              release notes
  agpatch.cmd, agpatch.sh   source launchers (Node.js in PATH)
  agpatch.exe               standalone Windows build output (git-ignored; Releases)
  dist/                     built VSIX output (git-ignored; Releases)
```

## License

MIT - see `LICENSE`.
