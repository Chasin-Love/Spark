# 16 - Windows Resource Signing: Python, qpdf, Poppler

Status: needs-info

## Parent

[Preinstalled Tools](../../preinstalled-tools/README.md). Rules are in the general spec's [Windows Signing](../../preinstalled-tools/README.md#windows-signing), and the Windows signing notes of [Python](../../preinstalled-tools/python.md#windows-signing), [qpdf](../../preinstalled-tools/qpdf.md), [Poppler](../../preinstalled-tools/poppler.md), [Pandoc](../../preinstalled-tools/pandoc.md), [LibreOffice](../../preinstalled-tools/libreoffice.md#platform-risks).

## Background

Windows 11 Smart App Control (SAC) in enforcement mode blocks exe, dll and pyd files without a trusted signature or cloud reputation. A freshly installed Windows 11 may be in SAC evaluation mode or enforcement mode. Most PE files in the preinstalled resources come from python-build-standalone, PyPI and conda-forge, all unsigned.

2026-11-04 check of current Windows x64 resources:

| Resource                                   | PE files | Already validly signed | Unsigned | Signed in this ticket |
| -------------------------------------- | ------- | ------------ | -------- | -------- |
| `python-3.12.16-20261026-win32-x64-r2` | 163     | 10           | 153      | 147      |
| `poppler-26.10.0-win32-x64-r1`         | 39      | 6            | 33       | 33       |
| `qpdf-12.4.2-win32-x64-r1`             | 12      | 6            | 6        | 6        |
| `pandoc-3.13-win32-x64-r1`             | 1       | 1            | 0        | 0        |
| LibreOffice win32-x64                  | 231     | 216          | 15       | 0        |

- The 6 Python files missing signatures are pip's launcher templates; see the Python spec.
- LibreOffice's unsigned files are not loaded by document conversion. The user decided LibreOffice stays unsigned.

The App's Windows signing already runs in CI, and this ticket reuses it:

- `scripts/sign-windows.ps1`: calls vsigntool and the SafeNet token, signing one file per call. Includes retries within the same rule, per-attempt timeout, timestamp-service fallback, and killing the process tree when stuck.
- `packages/desktop/scripts/sign-windows-hook.cjs`: only feeds files starting with `MZ` into the signing tool.
- `assertSignedWindowsResourceExecutable` in `packages/desktop/electron-builder.config.js`: uses `Get-AuthenticodeSignature` to verify the status is `Valid`, and the signing certificate fingerprint matches the App main program.
- The Windows packaging job runs on a runner with the `windows` tag, setting `SPARK_ENABLE_WINDOWS_SIGN=1`, plus `VSIGNTOOL_RETRY_COUNT`, `VSIGNTOOL_RETRY_DELAY_SECONDS`, `VSIGNTOOL_ATTEMPT_TIMEOUT_SECONDS`. The signing certificate lives only on that runner.

## What to build

- **Recipe field** `windowsSigning`:
  - Value is `forge` or `none`. `none` must carry a `reason`.
  - `forge` may carry `exclude`, each item with an exact path and reason.
  - A Windows recipe missing this field fails the build.
- **Recipe changes**:
  - Python win32-x64 and win32-arm64 use `forge`, with `exclude` listing pip's 6 launcher templates.
  - qpdf win32-x64, win32-arm64, and Poppler win32-x64 use `forge`.
  - Pandoc win32-x64 and LibreOffice's two Windows recipes use `none`.
- **Converter check**: when a Windows resource's `rewrite` points to a PE file, the build fails. Other converter behavior is unchanged, producing an unsigned intermediate archive.
- **Signing command**: placed in `scripts/preinstalled-tools/common/`, runs only on Windows.
  - Input: intermediate archives and intermediate resource descriptions.
  - Steps: unpack the archive; pick the files to sign per the spec, calling `scripts/sign-windows.ps1` one by one; complete all spec checks; repack with the shared-layer archive function; write out the final resource description and `provenance.windowsSigning`.
  - File selection, checks and the "compare after stripping signatures" live in testable functions. The signing program is replaceable for engineering tests.
- **Publish command**: a resource whose `windowsSigning` is `forge` is rejected without `provenance.windowsSigning`.
- **CI job**: add a manually triggered job, for example `sign:preinstalled-tools:windows`.
  - Runs on the Windows signing runner, with the same signing environment variables as the Windows packaging job.
  - Takes one or more intermediate archives, produces the final archives and resource descriptions as job artifacts.
  - Cannot use the SafeNet token at the same time as the Windows packaging job; queue with `resource_group`.
  - Add the new CI script to the exclude of `opensource/export.config.json`.
- **resourceId**：
  - The first published signed versions keep the existing numbering: Python win32-x64 `-r2`, qpdf win32-x64 `-r1`, Poppler win32-x64 `-r1`. The unsigned versions were never uploaded, so the spec's "no modification after upload" is unaffected (2026-11-04 user decision).
  - Once a signed version is uploaded, any content change gets a new `resourceId` per the spec.
  - macOS and Linux resources unchanged.

## Acceptance criteria

- [ ] User reviews and approves the spec and this ticket.
- [ ] Engineering tests added first, failing first, passing after the implementation changes:
  - Missing `windowsSigning`; `exclude` pointing to a nonexistent file, a non-PE file or an already-signed file; `rewrite` pointing to a PE file.
  - File selection looks only at `MZ` and signature status; already-signed files and non-PE files are not fed to the signing program.
  - Signing program failure; post-signing status not `Valid` or missing a timestamp; two certificate fingerprints in one resource; a signed file differing from the original after stripping the signature; other files modified.
  - The publish command rejects a `forge` resource without a signing record.
  - Tests use a local self-signed certificate or a stand-in signing program, needing no real certificate.
- [ ] The CI signing job runs once on each of Python, qpdf, Poppler's win32-x64 intermediate archives, all checks passing. Record each resource's signed-file count, total time and average per-file time.
- [x] The certificate fingerprints of the signed files match the main program's fingerprint in the current App installer. (2026-11-04 manually signed version, see Comments)
- [ ] Intermediate archives built twice by the original method, byte-for-byte identical.
- [x] With the three signed resources plus the existing Pandoc and LibreOffice resources, reran real-loopback per [13](13-other-platform-verification.md) layer 4, passing. (2026-11-04 manually signed version, see Comments)
- [ ] On a clean Windows 11 x64 VM with SAC enforcement mode on:
  - All five tools download, install, and their run checks pass;
  - The four document plugins' main flows each run once, all succeeding;
  - In the CodeIntegrity event log, there are no block records under the preinstalled directory. LibreOffice is included, proving its unsigned files are indeed not loaded.
- [ ] Record in [01](01-license-review.md)'s Comments: we sign third-party programs (including GPL's Poppler) with our own certificate, and signing does not change the program content.
- [ ] Synchronously update the resourceId and size figures in each tool spec.

## To Confirm

1. **Where the intermediate archives live**: where does the signing runner fetch them from? For example a shared directory on the Windows runner, an intranet file server, or passed in as the previous job's artifact.
2. ~~**qpdf numbering**~~: decided, the first release keeps the existing numbering; see What to build.
3. **Signing rules and certificate**:
   - Do the timestamp fallback rule `forge` and the main rule `forgedigicert` use the same certificate? If not, per the spec, two fingerprints in one resource fail.
   - What signing mode is `sign-windows.ps1`'s default `-m 3`? Is it SHA-1 plus SHA-256 dual signing?
4. **SAC VM**: where to prepare a clean Windows 11 with SAC enforcement mode on? SAC can only be enabled on a freshly installed system.

## Blocked by

- No code dependency. The CI job's launch depends on items 1 and 3 of "To Confirm"; SAC acceptance depends on item 4.

## Comments

- 2026-11-04: The user decided LibreOffice stays unsigned. The spec and this ticket go to the user for review first, implementation after.
- 2026-11-04: During development the CI job is skipped for now; the user decided to sign manually on the Windows signing runner for testing:
  - Same signing method as the App installer: call `scripts/sign-windows.ps1` file by file. Scope per this ticket: Python 147, qpdf 6, Poppler 33, 186 in total; pip's 6 launcher templates unsigned.
  - All 186 files signed successfully, 15.8 minutes total, median 3.7 seconds per file. All status `Valid` with timestamps, a single certificate fingerprint matching the App main program; the timestamp fallback rule did not trigger.
  - After stripping signatures, all 186 files are byte-for-byte identical to the originals. Repacked with the shared-layer archive function, entry names and permissions unchanged, only the signed files changed.
  - The signed version passed layer-4 real-loopback (14th run).
- 2026-11-04: Tested on a Windows 11 with SAC on (state 1): all signed versions ran normally. But neither the unsigned originals nor a newly compiled unsigned control program were blocked either, so it cannot prove signing is necessary. The user decided not to investigate further and to release the signed version.
- 2026-11-05: The five Windows x64 resources (signed Python, qpdf, Poppler, plus Pandoc, LibreOffice) have been uploaded to the intranet test server, and installers built from the test branch were tested on two computers. The Poppler install problem on the other computer is unrelated to signing; see the spec's "Install Transaction" step 7.
