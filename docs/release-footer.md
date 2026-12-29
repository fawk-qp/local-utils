## Downloads

| File | What it is |
|---|---|
| `agpatch.exe` | Standalone Windows executable. Double-click to run; Node.js is not needed for Antigravity patching. |
| `antigravity-clean-patch-<version>.vsix` | VS Code / Antigravity extension (plain JavaScript sources included). |
| `SHA256SUMS.txt` | SHA-256 hashes of both files above. |

## Quick start

1. Download `agpatch.exe` (optional: verify its SHA-256 against `SHA256SUMS.txt`).
2. Double-click `agpatch.exe`. It scans the installed binary, closes Antigravity
   if it is running, applies the patch, starts Antigravity again and opens a
   local thank-you page with GitHub links in the default browser. Pass
   `--no-browser` to skip opening the page.
3. Guided mode: run `agpatch.exe --interactive` to choose patch or restore
   manually. To roll back from the command line, close Antigravity and run
   `agpatch.exe --restore`.

Windows SmartScreen may warn about an unknown publisher because the executable
is not code-signed. Choose **More info -> Run anyway**, or build it yourself
from source (`node scripts/build-exe.cjs`).

`agpatch.exe` only changes client-side checks. Google still verifies the
account, project and location on its servers for real API calls. Not
affiliated with Google. Use at your own risk.
