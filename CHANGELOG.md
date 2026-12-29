# Changelog

## 1.0.0 - 2026-12-29

- Initial release.
- Antigravity `language_server` / `agy` binary patcher (PE, ELF, 64-bit Mach-O; x64 and ARM64) using Go `pclntab` gates.
- Gemini CLI patch with the original marker and environment variables.
- `.orig` backups, atomic writes, post-write verification and restore.
- VS Code / Antigravity extension (`antigravity-clean-patch-1.0.0.vsix`), built without npm dependencies.
- Standalone Windows `agpatch.exe` built from the same sources with Node.js SEA (no Node.js needed to run).
- Automatic mode for double-click use: closes Antigravity if it is running, patches, starts Antigravity again and opens the project page on GitHub (`--no-browser` disables the page).
- Guided mode (`--interactive`) asks before patch/restore, stops Antigravity only after confirmation and keeps the window open.
- GitHub Actions builds the VSIX and `agpatch.exe`, runs the test suite and attaches release assets plus `SHA256SUMS.txt` on `v*` tags.
