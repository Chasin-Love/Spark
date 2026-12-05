# Preinstalled Tool: Poppler

For the general contract see [Preinstalled Tools](README.md). This document covers Poppler's sourcing, trimming, path rewriting, font config and acceptance.

## Purpose

Document plugins call these commands directly in Bash, and the Python library pdf2image also calls `pdftoppm`:

| Command     | Purpose                              | Plugin          |
| ----------- | ------------------------------------ | --------------- |
| `pdftoppm`  | PDF to images, for visual checks and slide previews | docx, pdf, pptx |
| `pdftotext` | Extract PDF text                     | pdf             |
| `pdfimages` | Extract images from PDFs             | pdf             |
| `pdfinfo`   | Read PDF information                 | pdf             |

All four commands are preemptive entries with the same names as the system commands. The command names plugins call do not change. When a command is not found, plugins follow the [guidance for unavailable tools](README.md#plugin-calling-rules): on desktop they first prompt to see "Help → Preinstalled Tools", then the user chooses to wait or continue the original way.

## Sourcing

- Poppler officially publishes source only. The resources use conda-forge prebuilt packages: `poppler`, `poppler-data`, and their dependency closure.
- The recipe pins each conda package's filename and SHA-256. The dependency closure is solved once at packaging time and the result written into the recipe.
- The produced macOS arm64 development resource is Poppler 26.10.0, poppler-data 0.4.12, resource ID `poppler-26.10.0-darwin-arm64-r2`. It contains four commands, 52 Mach-O and 263 poppler-data files; the maximum of the Mach-O minimum-system-version fields is 11.0.
- The macOS x64 `poppler-26.10.0-darwin-x64-r1` was produced on 2026-11-05; the full recipe pins 332 payload files, including 52 Mach-O, maximum minimum system requirement 11.0. `libpoppler.165.0.0.dylib` declares `binary-dir-prefix` per actual bytes; Chinese CMap text extraction, rendering and the plain `binary` mode failure comparison were verified via Rosetta. Intel Mac native acceptance is still pending. The actual Windows x64 resource record is in [13](../issues/preinstalled-tools/13-other-platform-verification.md); the two Linux targets still only have input locks.
- The candidate version during research was 26.10.x. conda-forge's Linux packages use the glibc 2.17 baseline; measured 26.10 requires at most GLIBC_2.14 on linux-64 and at most 2.17 on aarch64. The final version is per the recipe.
- This round keeps 26.10, not falling back to 24.12 to dodge the path-rewrite problem. The checked 24.12 conda package uses official source, with no evidence of the JBIG2 fix being backported; [CVE-2024-56378](https://security-tracker.debian.org/tracker/CVE-2024-56378) involves that version's out-of-bounds read, publicly fixed in [ade9b5eb](https://gitlab.freedesktop.org/poppler/poppler/-/commit/ade9b5ebed44b0c15522c27669ef6cdf93eff84e). The resource has to process user-provided PDFs, so the old version cannot be chosen just because the main flow works.

| Platform                 | Source                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ |
| darwin-arm64、darwin-x64 | conda-forge osx-arm64、osx-64                                                                                |
| linux-x64、linux-arm64   | conda-forge linux-64、linux-aarch64                                                                          |
| win32-x64                | conda-forge win-64                                                                                           |
| win32-arm64              | Uses the win32-x64 resource, run via Windows 11 x64 emulation; the manifest's `platforms` includes win32-arm64, `binaryArch` is x64 |

## Trimming

- Keep only the four commands, their dynamic library dependency closure (computed from the Mach-O, ELF, PE dependency tables), plus `share/poppler` (poppler-data) and fontconfig's config directory.
- Remove headers, pkgconfig, static libraries, docs and other commands.
- Dynamic libraries resolve via relative paths: `$ORIGIN/../lib` on Linux, `@loader_path/../lib` on macOS. Entries do not need library-path environment variables.

## Path Rewriting

Conda packages carry compile-time hardcoded paths. Conda rewrites them at install; plain extraction does not.

- libpoppler embeds the poppler-data directory `<prefix>/share/poppler`, libfontconfig embeds the config directory `<prefix>/etc/fonts`.
- On macOS and Linux, none of the 13 Poppler commands has an argument, environment variable or config file that can specify the poppler-data directory. The Windows conda build locates `..\..\share\poppler` by the position of the DLLs inside `Library/bin`, i.e. `share/poppler` at the resource root. The fixed package's `windows-data.patch` first strips `bin`, then `Library`; this is a directory layout description, not proof of completed Windows runtime acceptance.

Consequence: when poppler-data is not found there is no error, but text in the following cases is silently lost, `pdftoppm` does not draw these characters, and `pdftotext` cannot extract them:

- The PDF uses a predefined CMap other than Identity-H/V, e.g. `UniGB-UCS2-H`.
- The PDF has no ToUnicode, and the font's Ordering is Adobe-GB1, Adobe-Japan1, Adobe-CNS1 or Adobe-Korea1.
- CJK fonts are not embedded and need substituting with system fonts.
- `pdftotext -enc GBK` or `-enc Big5`.

Older Chinese PDFs users bring often have these cases. PDFs exported by LibreOffice use Identity encoding with ToUnicode, unaffected per source inference.

Handling:

- At packaging time use conda public tooling to read the equivalent prefix field in `info/has_prefix` or `info/paths.json`; when both metadata exist, cross-check consistency. Write all placeholders of actually kept files into the manifest's `rewrite`, keeping the metadata's `text` or `binary` mode by default, leaving no declarations for trimmed files.
- 26.10's libpoppler fixes the data directory string's length into the compiled result. After NUL padding, the subdirectory name would be appended after the NUL, and the path the system actually receives misses the subdirectory. The macOS, Linux recipes explicitly select `binary-dir-prefix` per file needing the full path slot length preserved: pad the directory prefix with `/`, without moving the suffix, without inserting NUL. Each prefix must be followed by `/`, NUL or end of file; the public packaging check rejects placeholders in the middle of a name, undeclared ones and Windows resource declarations.
- At install time the preinstall process rewrites per the general spec. Other `binary` files keep the original NUL mode; on macOS rewritten Mach-O files get a fresh ad-hoc signature. The new mode's actual runtime effect on Linux is left for [13](../issues/preinstalled-tools/13-other-platform-verification.md) to verify.
- Conda's placeholder is long; user directories generally do not exceed it. When exceeded, report `unsupported`.
- The packaging check rejects undeclared build prefixes, preventing missed rewrites.

## Font Configuration

- Generate `etc/fonts/fonts.conf` at packaging time:
  - Reference only system font directories and user font directories, e.g. macOS's `/System/Library/Fonts`, `/Library/Fonts`, `~/Library/Fonts`; Linux's `/usr/share/fonts`, `/usr/local/share/fonts`, `~/.local/share/fonts`; Windows's system and user font directories.
  - Include files use paths relative to the config file.
  - The cache directory uses the user cache directory (`prefix="xdg"`).
- The entry environment sets `FONTCONFIG_FILE=${INSTALL_DIR}/etc/fonts/fonts.conf`.
- No fonts installed, no system font config modified.

## Resource Manifest

| Field     | macOS, Linux                                                    | Windows                                                |
| --------- | --------------------------------------------------------------- | ------------------------------------------------------ |
| Entry targets | `bin/pdftoppm`, `bin/pdftotext`, `bin/pdfimages`, `bin/pdfinfo` | `Library/bin/<command>.exe`                            |
| Entry environment | `FONTCONFIG_FILE=${INSTALL_DIR}/etc/fonts/fonts.conf`        | same as left                                           |
| `rewrite` | From has_prefix / paths.json, directory mode must be declared per file | From has_prefix / paths.json (per actually kept file scan) |

Runtime check: `pdftoppm -v` and `pdftotext -v`; the output (Poppler writes its version info to stderr) must contain `pdftoppm version <version>` and `pdftotext version <version>`. Each item times out at 60 seconds: macOS first load of these 49 ad-hoc signed libraries takes about 21-24 seconds (see the runtime check step of the general spec), the original 10 seconds made fresh installs reliably fail.

Windows signing: `windowsSigning` is `zcode`, see the general spec's [Windows signing](README.md#windows-signing). Checked `poppler-26.10.0-win32-x64-r1` on 2026-11-04: 39 PE files, 6 Microsoft-signed VC++ runtimes kept unchanged, the 33 unsigned (4 commands and 29 DLLs) need signing. The Windows resource has no `rewrite`.

## Licensing

- Poppler：GPL-2.0-or-later。poppler-data：BSD-3-Clause AND (GPL-2.0-only OR GPL-3.0-only)。
- Dependencies: cairo is LGPL-2.1 or MPL-1.1, nss is MPL-2.0, freetype is FTL or GPL-2.0, fontconfig and lcms2 are MIT, libtiff is HPND, the rest per each package's `info/licenses/`.
- `LICENSES/` aggregates each conda package's `info/licenses/`. When a subpackage lacks license text, explicit supplementary inputs with pinned official version URL, size and SHA-256 are used; the local recipe supplies FreeType and SQLite's license and copyright notices, not substituting conda build script licenses. `SOURCES.json` records each package's upstream source address and digest, taken from the in-package recipe. GPL components' source archives are uploaded to the CDN archive.
- For whether distribution obligations are met, see [legal review](../issues/preinstalled-tools/01-license-review.md).

## Size (macOS arm64, measured)

- Resource: `poppler-26.10.0-darwin-arm64-r2`.
- Download archive: **32603714 bytes**; manifest installed bytes: **82004944 bytes**.
- The installed bytes figure is the measure of the archive's expanded content, not filesystem allocated space. Other platforms' actual sizes are per their own resource manifests.

## Acceptance

| ID    | Preconditions and operation                     | Must observe                                                |
| ----- | ----------------------------------------------- | --------------------------------------------------------- |
| PP-01 | A Chinese PDF, fonts not embedded, encoded `UniGB-UCS2-H` | `pdftoppm` renders complete Chinese; `pdftotext` extracts complete text |
| PP-02 | LibreOffice-exported Chinese PDF (control group) | Same as above                                             |
| PP-03 | The pdf plugin renders a page via pdf2image    | pdf2image finds the preinstalled `pdftoppm`, renders successfully |
| PP-04 | Install directory path contains spaces and Chinese | Commands run normally after rewriting, poppler-data readable |
| PP-05 | Disable Poppler's "Agent uses preinstalled version" | `command -v pdftoppm` points to the system version or is not found |
| PP-06 | Windows arm64 real device (manual)             | Four commands runnable under x64 emulation; on runtime check failure report per `runtime` |
| PP-07 | macOS 13 and 15 real devices (manual)          | Rewritten and re-signed programs show no system dialogs    |
