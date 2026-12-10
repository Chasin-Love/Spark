# Preinstalled tool: qpdf

The shared contract is in [预装工具 (preinstalled tools)](README.md).

## Purpose

The pdf plugin calls `qpdf` in Bash for page splitting and merging, size optimization, encrypt/decrypt and repair; see the §qpdf section of `pdf/briefs/process-advanced.md`.

`qpdf` is the first-priority entry. The command name the plugin calls is unchanged. When the command is not found, the plugin follows the [工具不可用时的引导 (guidance when a tool is unavailable)](README.md#plugin-calling-rules): desktop first prompts to check “帮助 → 预装工具” (Help - Preinstalled tools), then the user chooses to wait or continue the original way.

## Source and version

- All six platforms uniformly use conda-forge's `qpdf` package and its dependency closure, on one version. The recipe pins each package's filename and SHA-256.
- Official binaries are not used: the official Linux package requires GLIBC 2.34, above the desktop floor of 2.28; the official macOS package requires macOS 15.0, above the desktop minimum of 13.0.
- conda-forge's Linux package uses the glibc 2.17 baseline, its macOS package requires 11.0, and Windows arm64 has a native package.
- The current pinned input version for the six platforms is 12.4.2. The full closure and produced status follow the recipe and production evidence; `.inputs.json` only represents pinned sources, not that anything was produced or run.
- macOS x64's `qpdf-12.4.2-darwin-x64-r1` was produced 2026-11-05; the full recipe pins 10 payload files including 6 Mach-O, with max/min system requirement 11.0. Relocation, PDF checks and AES-256 encrypt/decrypt under a Chinese-space path were verified through Rosetta; native Intel Mac acceptance is still in [13](../issues/preinstalled-tools/13-other-platform-verification.md#macos-x64-资源补齐2026-11-05).

## Trimming and rewriting

- Only the `qpdf` command and its dynamic library dependency closure are kept. Headers, pkgconfig, static libraries and docs are removed.
- Packaging reads `info/has_prefix`, or the equivalent `prefix_placeholder` / `file_mode` in newer packages' `info/paths.json`. When both exist they are checked for agreement; rewrite declarations for all kept files go into `rewrite`, and trimmed files generate no dangling declarations. The packaging check rejects undeclared build prefixes.

## Resource manifest

| field              | macOS, Linux | Windows                |
| ------------------ | ------------ | ---------------------- |
| entry `qpdf` target | `bin/qpdf`  | `Library/bin/qpdf.exe` |

Run check: `qpdf --version`, whose output must contain `qpdf version <version>`.

Windows signing: `windowsSigning` is `forge`; see [Windows 签名 (Windows signing)](README.md#windows-signing) in the shared spec. 2026-11-04 check of `qpdf-12.4.2-win32-x64-r1`: 12 PE files, the 6 Microsoft-signed VC++ runtimes kept unchanged, the 6 unsigned ones (`qpdf.exe` and 5 DLLs) to be signed.

## Licensing

- Apache-2.0 (optionally Artistic-2.0). `NOTICE` carries sphlib's MIT notice. Dependency packages' licenses follow each package's `info/licenses/`.
- `LICENSES/` aggregates LICENSE, NOTICE and dependency license texts. `SOURCES.json` records source URLs and digests.
- Linux's libgcc and libstdcxx packages place the GCC runtime exception in `share/licenses/`. The recipe explicitly keeps that license file and completes the GPL-3.0 text with the pinned-official-source GCC `COPYING3`; the conda build script's BSD LICENSE is not used in place of the runtime license. Extra license inputs are likewise checked for size and SHA-256, with sources kept alongside the recipe; the distribution conclusion remains legal's call.

## Size (measured on macOS arm64)

- Resource: `qpdf-12.4.2-darwin-arm64-r1`.
- Download archive: **4221220 bytes**; manifest install byte count: **11065398 bytes**.
- The install byte count measures the archive's expanded content, not filesystem allocation. Other platforms' actual sizes follow their own resource manifests.

## Acceptance

| ID    | preconditions and action                 | required observable result              |
| ----- | ---------------------------------------- | --------------------------------------- |
| QP-01 | pdf plugin's split, merge, encrypt/decrypt and repair commands | results readable by pypdf, page count and encryption state verified |
| QP-02 | qpdf's "Agent uses preinstalled version" turned off | `command -v qpdf` points to the system version or finds nothing |
| QP-03 | Windows arm64 real device (manual)       | native package runs                     |
