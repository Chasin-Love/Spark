# Preinstalled tool: Pandoc

For the general contract, see [预装工具](README.md) (Preinstalled tools).

## Purpose

The docx plugin calls `pandoc` in Bash to read Word document content: `-t plain` and `-t markdown` in `routes/read.md`, plus the post-edit content checks in `routes/edit.md` and `routes/format.md`. The plugin does not use Pandoc to generate deliverable files.

`pandoc` is a preemptive entry. The command name the plugin calls is unchanged. When the command is not found, the plugin follows [工具不可用时的引导](README.md#plugin-calling-rules) (Guidance when a tool is unavailable): on desktop it first prompts to check "Help → Preinstalled tools", then the user chooses to wait or continue the original way.

## Source and versions

- Use Pandoc's officially published binaries (GitHub releases). The recipe pins the file URL and SHA-256.
- Each platform takes the latest version that "runs on the oldest system the desktop supports". The official macOS binaries require a higher macOS from newer versions onward, so macOS uses an older version:

| Platform               | Version     | Notes                                                                                        |
| ---------------------- | ----------- | -------------------------------------------------------------------------------------------- |
| darwin-arm64           | 3.1.12.2    | Minimum system 12.0. 3.1.12.3 onward requires 14+                                            |
| darwin-x64             | 3.8.1       | Minimum system 13.0. 3.8.2 onward requires 15.0                                              |
| linux-x64, linux-arm64 | 3.13        | Statically linked, no GLIBC requirement                                                      |
| win32-x64              | 3.13        | Official zip                                                                                 |
| win32-arm64            | 3.13 (x64)  | No official arm64 build. Uses the win32-x64 resource, run via Windows 11 x64 emulation; `binaryArch` is x64 |

- The version data above comes from the official binaries' Mach-O headers; the recipe and packaging checks are authoritative.
- 2026-11-05: `pandoc-3.8.1-darwin-x64-r1` was rebuilt with the description updated to the current 60-second run-check limit; the archive is byte-identical to the original artifact. Chinese Word content reading was verified through Rosetta; this does not change the rule that arm64 users use the native resource, nor does it mean Intel Mac native acceptance is complete. Evidence: see [13](../issues/preinstalled-tools/13-other-platform-verification.md#macos-x64-资源补齐2026-11-05).
- conda-forge's newer versions just repackage the official binaries with no lower minimum system version, so they are not used.
- Do not run x64 3.8.1 on arm64 via Rosetta: the user's machine may not have Rosetta installed, and installing it triggers a system prompt.
- No self-compiling: maintaining a Haskell toolchain is costly. The plugin only uses Pandoc to read content, so the risk of older versions is small. At acceptance, compare each platform's output on the same sample set; if differences affecting readability appear, re-evaluate self-compiling.

## Resource manifest

| Field                | macOS, Linux | Windows      |
| -------------------- | ------------ | ------------ |
| Entry `pandoc` target | `bin/pandoc` | `pandoc.exe` |
| `rewrite`            | None         | None         |

- Run check: `pandoc --version`, and the output must contain `pandoc <version>`. 60-second timeout: on Windows, Defender scans the ~240 MB `pandoc.exe` before first execution, measured at 8.6-11.3 seconds (see the run-check step in the general spec); the old 10 seconds caused occasional failures on fresh installs.
- The official macOS binary carries a Developer ID signature and hardened runtime, kept unchanged.
- Windows signing: `windowsSigning` is `none`. The official `pandoc.exe` already has a valid signature (SignPath Foundation), kept unchanged. See the general spec's [Windows 签名](README.md#windows-signing) (Windows signing).

## License

- GPL-2.0-or-later; the `COPYRIGHT` file lists exceptions and the licenses of statically linked libraries. The official archive ships no license text, so at packaging time it is taken from the corresponding version's source archive and placed into `LICENSES/`.
- `SOURCES.json` records the source URL and digest. The source archive is uploaded to the CDN for archiving.
- Whether distribution obligations are met: see [法务确认](../issues/preinstalled-tools/01-license-review.md) (Legal review).

## Size (measured on macOS arm64)

- Resource: `pandoc-3.1.12.2-darwin-arm64-r1`.
- Download archive: **35113160 bytes**; manifest installed byte count: **181323120 bytes**.
- The installed byte count measures the archive's extracted content, not filesystem-allocated space. Other platforms' actual sizes follow their own resource manifests.

## Acceptance

| ID    | Preconditions and actions                                                             | Required observed result                          |
| ----- | ------------------------------------------------------------------------------------- | ------------------------------------------------- |
| PD-01 | Run `pandoc -t plain` and `-t markdown` on the same set of docx samples (with Chinese, tables, lists) on each platform | Content complete; per-platform output differences recorded |
| PD-02 | Turn off Pandoc's "Agent uses the preinstalled version"                                | `command -v pandoc` points to the system version or is not found |
| PD-03 | Run the darwin-x64 and darwin-arm64 resources on a real macOS 13 machine (manual)      | Both run, no system dialogs                      |
| PD-04 | Real Windows arm64 machine (manual)                                                   | Runs under x64 emulation; run-check failures are reported as `runtime` |
