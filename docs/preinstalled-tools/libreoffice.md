# Preinstalled Tool: LibreOffice

For the general contract see [Preinstalled tools](README.md). This document covers LibreOffice's source, resource build, entry and the unified plugin entry. For the implementation and acceptance records of the first phase see [01](../issues/document-tool-preinstall/01-libreoffice-preinstall.md) and tickets 02 to 12.

## Purpose

Document plugins use LibreOffice for document-to-PDF, PPT conversion, converting legacy `.doc` to `.docx`, and spreadsheet formula recalculation.

- In the preinstall chain LibreOffice is an ordinary tool: `toolId` is `libreoffice`, the dedicated entry is `zcode-soffice`, and it does not take over the name `soffice`.
- The preinstall chain no longer has LibreOffice-specific code, environment variables or install record formats.
- The logic for calling LibreOffice correctly (separate profile, recalculation macro, font substitution, rerun on failure) belongs to the unified plugin entry. The user's own LibreOffice also needs this logic.

## Platforms and versions

| Platform         | Version   | Source     | Status                                                                     |
| ------------ | ------ | -------- | ------------------------------------------------------------------------ |
| darwin-arm64 | 26.8.1 | official dmg | r2 produced, real run acceptance on this machine passed; deployed to CDN                              |
| darwin-x64   | 26.8.1 | official dmg | r2 produced, structure check and Rosetta unified-entry verification passed; native Intel Mac acceptance pending |
| win32-x64    | 26.8.1 | official msi | r3 produced; Windows real run acceptance (real-loopback) passed                     |
| win32-arm64  | 26.8.1 | official msi | r3 produced, structure check passed, not run; never produced before                          |
| linux-x64    | 25.8.7 | official deb | produced, the GLIBC needed by all ELF files is no higher than 2.28, not run                        |
| linux-arm64  | —      | —        | Blocked: 26.8.1, 26.2.6 and 25.8.7 all need GLIBC 2.34                         |

- The existing first-phase artifacts use r1. This phase's recipe uses r2, and is rebuilt through the general packaging checks (including a Mach-O minimum system version no higher than 13.0), `LICENSES/` and `SOURCES.json`, and the new manifest fields. The Windows recipe was then raised to r3, filling in the MSI empty directories (see "Source and conversion" below). For the actual output and verification records see [07](../issues/preinstalled-tools/07-packaging-common-and-libreoffice.md); the existence of a recipe does not mean it has been produced.
- As of 2026-11-06 the resources deployed to `cdn-zcode.z.ai` and wired into the built-in manifest are darwin-arm64 r2, darwin-x64 r2 and win32-x64 r3; the catalog and digests follow the built-in resource manifest of the general spec. Production download targets of the other platforms are not inferred from whether a recipe exists.
- The build entry is `scripts/preinstalled-tools/libreoffice/convert.mjs`; for the shared gates and the grouped address publishing entry see [Resource build tools](../../scripts/preinstalled-tools/README.md).
- A LibreOffice already installed on the system has no version threshold, and old and development versions can both be used. The managed version is chosen by actual acceptance, and is not a threshold for system versions.

## Source and conversion

- Use the binaries officially released by LibreOffice, and check the official GPG signature. Do not compile it ourselves, and do not modify the official binaries.
- Official mirrors keep only the last few versions, so the resources are placed on the Spark CDN, and the runtime does not download from public mirrors.
- Source downloads are capped by the byte count in the recipe, and abort and clean up immediately when exceeded. The full source cache is written with a non-overwriting atomic publish; when concurrent builds hit the same input name, size and digest are rechecked.
- macOS: take the `.app` out of the dmg, and keep the official signature seal unchanged. Check the signature strictly before and after copying, and check the architecture with `lipo`. The bundled fonts go into a separate resource view `resource-base/` inside the install directory.
- The official macOS app's `LibreOffice.app/Contents/Frameworks/LibreOfficePython.framework/Versions/3.13/lib/python3.13/site-packages/pip/_vendor/distlib/` contains `t32.exe`, `w32.exe`, `t64.exe`, `w64.exe`, `t64-arm.exe` and `w64-arm.exe`. They are launcher templates that pip reads and copies when generating Windows command scripts, not run entries or loaded libraries of this resource; deleting them would break the app signature seal. By the general rule the recipe declares, file by file, the exact path, SHA-256, source and purpose for each template whose architecture does not match; templates whose architecture does match cannot be declared as exceptions. A path or digest change after a template upgrade must be reviewed again, and is not waved through in bulk by directory or extension.
- `site-packages/setuptools/` of the same Python also contains `cli.exe`, `cli-32.exe`, `cli-64.exe`, `cli-arm64.exe`, `gui.exe`, `gui-32.exe`, `gui-64.exe` and `gui-arm64.exe`. The Windows launcher generation logic in `command/easy_install.py` reads and copies these files as byte strings, and they are reviewed under the same exact declaration rule above; the arm64 resource declares only six mismatched items.
- `LibreOffice/program/python-core-3.11.15/lib/` of Linux x64 25.8.7 likewise contains the pip/distlib and setuptools templates above and their reading logic. That recipe checks the exact path, digest and purpose item by item against the signature-verified input, and declares only the ten templates that do not match x64.
- Windows: extract the app directory with `msiextract`. VC++ runtime libraries are extracted from the signature-verified embedded CAB by the unique file ID in the MSI File/Media tables, then chosen by the actual PE architecture, without depending on the System64 directory left by generic unpacking. The entry and the bundled DLLs must match the target PE architecture; besides the base DLLs, also check that the VC++ DLLs referenced by the program's import table are complete. Stop the build when a required DLL with a licensed source is missing. Do not treat the redistributable installer as an app-local runtime. The selected runtime libraries, like the app directory files, are checked by the build path gate against the source and digest of the signature-verified MSI.
- Windows: `msiextract` only extracts files, and does not rebuild the empty directories that the MSI creates through the CreateFolder table. At build time, fill in these empty directories inside the app directory per the MSI CreateFolder, Directory, Component and File tables, so the result matches the official install. The app directory is determined as the parent of the `program` directory containing `soffice.com` in the File table, and does not depend on the `msiextract` output directory name; entries outside the app directory do not enter the resource. Stop the build when a component has an install condition, the directory chain is broken, or a directory name is unsafe.
  - Reason: `share/uno_packages/cache/uno_packages` is the cache location of the shared extension repository, inside the install directory and not inside the per-call private config directory. When the directory is missing, several LibreOffice processes starting fully for the first time create it at the same time; the process that creates it later gets `NameClashException` while syncing the extension repository and then ends with `SalAbort`, while `soffice.com` still returns 0 and the conversion silently produces nothing. When the directory exists, LibreOffice does not write to the install directory.
- Linux: read only the data archive of the official deb and merge the app directory, without running maintainer scripts. Check the ELF64 architecture; read the actually required GLIBC from the GNU version-needs table, and stop when it is above 2.28, the ABI is unknown or it cannot be read. This check does not mean the system shared libraries are complete.

## Bundled Chinese fonts

- Fonts: unmodified Noto Sans CJK SC Regular and Noto Serif CJK SC Regular, SIL Open Font License 1.1.
- The source is pinned to commit `f8d157532fbfaeda587e826d4cd5b21a49186f7c` of [Noto CJK](https://github.com/notofonts/noto-cjk). The SHA-256 of the fonts and license files is written in the recipe.
- The fonts take effect only for this LibreOffice, and are not installed into the system font directory. When the font a document specifies exists on the system, the system font is used; when it does not exist, the bundled font substitutes.

## License and source

- The original LibreOffice license files are kept in the app directory. `LICENSES/` at the resource root collects the license texts of LibreOffice, the bundled fonts and the Windows VC++ runtime libraries.
- `SOURCES.json` records the URL of the official installer, the actual digest, the full fingerprint of the signature verification public key, and the source location of the matching version, for example [26.8.1 source](https://download.documentfoundation.org/libreoffice/src/26.8.1/).

## Resource manifest

| Field                        | macOS                                                  | Windows                           | Linux                         |
| --------------------------- | ------------------------------------------------------ | --------------------------------- | ----------------------------- |
| Target of the `zcode-soffice` entry | `LibreOffice.app/Contents/MacOS/soffice`               | `LibreOffice/program/soffice.com` | `LibreOffice/program/soffice` |
| Entry arguments                    | `-env:BRAND_BASE_DIR=${INSTALL_DIR_URL}/resource-base` | none                                | none                            |
| Entry environment                    | `SAL_USE_VCLPLUGIN` defaults to `osx`                       | none                                | none                            |
| `rewrite`                   | none                                                     | none                                | none                            |

- The macOS entry arguments let the officially signed `.app` read the bundled fonts in the resource view, without modifying the app itself.
- macOS entry environment: the default `svp` backend for headless calls cannot recognize the system PingFang in the real official 26.8.1, so the `osx` backend is used by default. When the caller sets a backend explicitly, the caller's setting is kept.
- Windows uses the console entry `soffice.com`.
- Run check: `zcode-soffice -env:UserInstallation=${CHECK_TEMP_URL} --version`, and the output must contain `LibreOffice <版本>` (LibreOffice <version>), with a 30 second timeout. A separate profile directory ensures the check does not read or write the user's default config.
- Downloads do not resume. Users with slow networks who often quit the app may need to download again several times; the measured size for this phase is below.

## Unified plugin entry

The four document plugins each carry an identical `scripts/zcode_libreoffice.py` and `scripts/libreoffice-profile/`. At runtime plugins do not look across plugin directories. The engineering gate checks that the four copies are byte-identical.

Commands: `check`, `run -- <LibreOffice arguments>`, `recalc <file>`. The unified entry uses only the Python standard library, and runs on any Python 3.9 or above. Its own launch method is in the [Python spec](python.md#plugin-calling-rules).

### Finding the program

```text
Look up on every call, no caching
1. zcode-soffice on PATH (on Windows looked up by PATHEXT, i.e. zcode-soffice.exe) → preinstalled version
2. A LibreOffice already installed on the system (any version, including development builds) → system version
3. Neither found → guidance
     SPARK_PREINSTALLED_TOOLS_AVAILABLE is set: the preinstalled version is not ready or has been turned off; point to "Help → Preinstalled tools",
                                      and the user chooses to wait, turn the switch on, or have the Agent install per setup.md
     The variable is not set: install per setup.md
   After installing, still call through the unified entry, never soffice directly
```

- When the system version is used, output its version and the reason the preinstalled version was not used: "未就绪或已关闭" (not ready or turned off), or "运行失败：<原因>" (run failed: <reason>).
- When a system program exists but the version probe fails (cannot start, non-zero exit or timeout), do not treat it as absent: report "系统 LibreOffice 无法运行：<程序与原因>" (system LibreOffice cannot run: <program and reason>). When `SPARK_PREINSTALLED_TOOLS_AVAILABLE` is present, still attach the note on the preinstall status, but give no "not found" install guidance.
- A symlink entry of a system program keeps the original call path; the resolved target is used only to check whether the file is valid.
- When the preinstalled version fails to start, exits non-zero, times out or lacks the recalculation receipt: first terminate this process, clean up the profile and receipt, then rerun once with the system version. When the system version fails, report directly with no retry. User cancellation and user argument errors do not trigger a rerun. A nonexistent recalculation file is an argument error and is reported directly before finding the program.
- When the entry is deleted in the middle of a call, this call is handled as "failed to start", and likewise rerun once with the system version.

### Isolation of each call

- Each call, including the version probe, copies the profile template into a separate temporary directory, passes it with `-env:UserInstallation=<file URL>`, and deletes it after the child process exits. Paths are encoded as file URLs, supporting spaces and Chinese characters. The user's default config directory is not read or written.
- User arguments cannot override `-env:UserInstallation`. `-env:BRAND_BASE_DIR` of the preinstalled version is passed in by the entry, and the unified entry no longer passes this argument.
- The profile template marks initialization as done, to keep LibreOffice's first start from overwriting this run's macros with the preset Standard macro library. The macro security level is not lowered.
- Missing Chinese fonts use the `org.openoffice.VCL/FontSubstitutions` candidate table: SimSun prefers Noto Serif CJK SC, SimHei prefers Noto Sans CJK SC, and the official original candidates are kept after that. Installed fonts still hit first. The Always config that forcibly replaces existing fonts is not used.
- For a system version on macOS: when the program has a native plugin beside it, the `osx` backend is used by default; programs or wrappers that support only headless keep their original backend. Only the environment of this child process is set.
- Forbid this LibreOffice child process from writing Python bytecode. Some caches in the official DMG are inconsistent with the source time, and regenerating them would change files sealed by the signature.

### Recalculation

- The macro explicitly opens the target workbook from this run's profile, forbids running macros inside the workbook, forbids auto-updating external links, then calculateAll, saves and closes.
- The macro writes out the success receipt of this call. No receipt, a non-zero exit or a timeout all count as failure, and do not enter the later result scan.

### Cancellation and cleanup

- The format CLI and the direct call entry share the SIGTERM handling: first cancel the main coroutine, wait for the LibreOffice child process to end, clean up the profile and the conversion temporary directory, then exit. Cancellation of the async embedding API is the caller's responsibility.
- Child process creation is also protected: when the system has already started the program but the creation result has not returned yet, first obtain and terminate this process group, then release the profile.
- PDF conversion declares the temporary output paths it owns through `temporary_outputs`. These paths are cleaned before each attempt, to keep files left by a failed preinstalled version from posing as the success result of the system version.

### Removed relative to the first phase

- Reading `SPARK_PREINSTALLED_TOOLS_RECORD` and the install record, and checking the record address identity and the install directory.
- The `usage/` call marker, the `deletion-gate` check and the `installationId` re-read. Deletion protection changes to "remove the entry first, then check processes" from the general spec.
- Judging by the program directory whether the preinstalled version has a native plugin. The backend of the preinstalled version is provided by the entry environment.

### Known limitations

- On Windows, when the launcher exits first, the ownership of descendant processes is still not fully solved: `taskkill /T` depends on a surviving root process, and no Win32 Job Object is used.

## Platform risks

- Windows: confirm that the program extracted from the MSI runs without administrator rights and the bundled VC++ runtime takes effect; confirm that the shim entry passes file URL arguments containing spaces, Chinese characters and `%` correctly.
- Windows signing: `windowsSigning` is `none`, see [Windows signing](README.md#windows-signing) in the general spec. On 2026-11-04 win32-x64 was checked: 231 PE files, and the 15 without signatures are only the Firebird database driver `fbintl.dll` and the launcher templates of pip and setuptools in the built-in Python, which document conversion does not load. This conclusion was verified on a machine with SAC enforcement mode on.
- macOS: keep the symlinks, executable permissions and signature inside the `.app`; no Gatekeeper prompt appears on first run.
- Linux: confirm the system shared library dependencies; the GLIBC requirement is no higher than 2.28.

## Size (measured on macOS arm64)

- Resource: `libreoffice-26.8.1-darwin-arm64-r2`.
- Download archive: **331093482 bytes**; manifest install bytes: **843505534 bytes**.
- Install bytes are measured on the expanded archive content, not on file system allocated space. The actual size of other platforms follows their own resource manifests.

## Acceptance

| ID    | Preconditions and action | Result that must be observed |
| ----- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| LO-01 | Each target platform, an ordinary user, paths containing spaces and Chinese characters (during development only macOS arm64 is verified) | The resource matches correctly; it starts in the user directory and completes conversion; no administrator rights needed |
| LO-02 | Real Word, PPT and Chinese layout samples; the Chinese font specified by the document present and absent respectively | The converted output opens, and content and pagination can be checked; when the font exists the system font is used, when absent the bundled font is used, with no missing-glyph boxes; screenshot evidence is kept |
| LO-03 | A real workbook with formulas and error samples | The recalculation macro actually runs, cached results are correct, and formula errors are recognized; the macro comes from the separate profile of this call |
| LO-04 | The user is using their own LibreOffice, while two real documents are converted or recalculated | Output and temporary profiles do not pollute each other; the user's LibreOffice is not taken over and its config is unchanged |
| LO-05 | The PDF plugin's Office to PDF, and Word `.doc` to `.docx` | Both complete through the unified entry, and the results can be checked |
| LO-06 | Turn off LibreOffice's "Agent 使用预装版本" (Agent uses the preinstalled version) | The unified entry uses the system version, and outputs "未就绪或已关闭" (not ready or turned off) |
| LO-07 | The preinstalled version fails to run (for example a timeout), and the system version is available | After cleanup rerun once with the system version; cancellation does not rerun |
| LO-08 | Neither the preinstalled nor the system version is available, on desktop | Outputs the preinstall-not-ready guidance for the user to choose; no automatic install |
| LO-09 | Check the macOS app signature before and after the call | The signature stays valid |

A normal program exit code cannot replace correct results. Invisible macros, missing fonts and conversion quality problems must keep diagnosable evidence, and the problems must not be hidden by skipping checks or calling other office software.
