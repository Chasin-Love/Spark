# LibreOffice installation in a non-managed environment

Use this guide when the unified launcher finds no usable installation and installation is chosen. The launcher discovers the preinstalled entry on PATH; desktop availability only selects the installation guidance.
On desktop (`SPARK_PREINSTALLED_TOOLS_AVAILABLE` is set), report the unavailable preparation state and its reason, then ask the user to wait or let the Agent install. Keep existing files. After installation, use the unified launcher rather than soffice directly.


`recalc` (formula recalculation), `.xlsx` → PDF, and `.csv` → `.xlsx` all run through
LibreOffice/`soffice`. It is *install-on-demand* only in the sense that it is installed the moment a
task needs it.

**If LibreOffice is not installed, tell the user what it is needed for and how large the download is, and ask before installing. The download is the user's decision.**

**Rules:**
- Tell the user the package is large (roughly several hundred MB) and ask whether to install it **before** downloading anything.
- If the user says no, or the install fails, preserve completed files and continue with a program already on the user's machine (Excel, WPS Office, Numbers) or skip the steps that need LibreOffice, and warn that output fidelity may differ.
- Never download or install without the user's yes.


**REQUIRED sequence — no steps skipped, in this order:**

1. **Explain the necessity to the user.** LibreOffice is what actually recalculates the formulas so
   errors (`#REF!`, `#DIV/0!`, `#VALUE!`) surface before delivery — without it, formula results are
   unverified and the Live Formula Guarantee cannot be honored.
2. **Tell them the download is large** (roughly several hundred MB) and may take a while. This is
   information for the user. **Ask whether to install it, and proceed only on a yes.**
3. **Install it (after the user's yes).** **Preferred source — the official LibreOffice download:**
   `https://download.documentfoundation.org/libreoffice/stable/26.8.0/` — pick the
   subdirectory for the platform/arch (`deb/x86_64`, `deb/aarch64`, `rpm/x86_64`, `mac/aarch64`,
   `mac/x86_64`, `win/x86_64`, `win/aarch64`) and install the main package from it. If 26.8.0 is
   gone, use the newest version under `.../libreoffice/stable/`. Full per-platform commands:
   [`env_setup/setup.md`](setup.md) → *"LibreOffice — Recommended Download Source"*.
   Package-manager fallback, only if the mirror is unreachable: macOS
   `brew install --cask libreoffice`; Linux (Debian/Ubuntu) `sudo apt install libreoffice-core`;
   Windows `winget install TheDocumentFoundation.LibreOffice`.
4. **Register the binary on `PATH`, then re-verify.** An install that leaves `soffice` off the
   executable search path looks identical to "not installed" on the next probe — that is what causes
   the same several-hundred-MB package to be downloaded twice. **The mechanism differs per OS**
   (Linux/macOS: symlink into `/usr/local/bin`; Windows: append the program dir to the user `PATH`
   with `setx`). Full per-OS commands: [`env_setup/setup.md`](setup.md) → *"Register the
   binary on PATH"*. Re-run `"$(command -v spark-python || command -v zcode-python || command -v python3)" "$XLSX_SKILL_DIR/../../scripts/spark_libreoffice.py" check` and only continue once it prints a version.
   Corollary: **probe before installing** — if the binary already exists on disk but off-`PATH`,
   register it instead of reinstalling.
5. **If the user declined, or an attempted install failed,** you may use software already
   on the user's machine (Excel, WPS, Numbers). Report what you used and which verification
   steps were skipped.

> **The rule is simple: the user decides.** Install only after a yes; on a no or a failed
> install, use what is available and say so.

---
