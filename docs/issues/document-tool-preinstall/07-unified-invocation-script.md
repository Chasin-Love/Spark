# 07 — Unified Invocation Script and Config Template (Upstream Plugin Repo)

Status: done

## Parent

[01 — Desktop Document Tool Preinstall: LibreOffice](01-libreoffice-preinstall.md)

## What to build

Provide a unified script for invoking LibreOffice in the upstream plugin repo; all document plugins use LibreOffice through it.
This finds the right program reliably, keeps invocations from interfering with each other, and never touches the user's own LibreOffice.

- Lookup order and failure behavior follow spec 01 "Agent and document plugin invocation": re-read the current managed record each time; when managed is unavailable, state the reason and use any system version (including Dev); when neither has a usable program, go to setup.md. When the desktop has a target, the user first picks wait or install, and the unified script is still used afterward.
- When managed startup or run fails (non-zero exit, timeout, no success receipt), after cleanup rerun once with the system program; a system failure is reported plainly, and a cancel is not rerun. Each attempt uses an independent profile and a fresh receipt. Formula errors are reported by the existing scan and are not rerun as LibreOffice process failures.
- Environment variables only locate the record and do not control install permission; remote, Web, CLI and container environments without the variable keep the original install guidance.
- For PDF conversion the caller declares temp artifacts inside its private directory, and the unified entry cleans those files before every attempt; when the system exits successfully without producing a new PDF, residue from a managed failure must not be accepted. Inputs and old delivered files are outside the cleanup scope.
- On each invocation, copy the Spark-specific config template to an independent temp directory and pass it via `-env:UserInstallation` (encoded as a file URL, supporting spaces and Chinese paths),
  and delete it after the call. The template contains the spreadsheet recalculation macro and font substitution settings. The user's default config directory is never read or written.
- Excel recalculation is first changed to run through this script, replacing the existing practice of "writing the macro into the user's default config".
  The existing practice also writes to the wrong location on Windows; the reason must be stated in the commit message.
- No minimum version is set for the system program. The managed candidate first measures 26.2.x and keeps compatibility and real-document results.
- The system program keeps the discovered absolute invocation path; symlink resolution is only for file checks; neither version probing nor actual operations may lose the entry name. Regression uses real subprocesses dispatched by entry name, covering valid links and skipping of broken links.
- Changes are done in the upstream plugin repo first; importing into this repo happens in 08.

## Acceptance criteria

- [x] The managed, system fallback and unmanaged modes work in the order above; when not ready, the reason and install choices are stated.
- [x] LOP-17 (script level): when no usable version exists, output the reason and install guidance, and the user decides to wait or install.
- [x] LOP-18 (script level): when only a system version exists, use system LibreOffice and say so; do not call Word, WPS or other office software.
- [x] LOP-21 (script level): the recalculation macro comes from this invocation's independent profile, cached results are correct, and formula errors are recognized.
- [x] LOP-22 (script level): while the user has their own LibreOffice open, converting two documents at once leaves outputs and temp profiles uncontaminated; the user's program is not taken over and the default config is unchanged.
- [x] The new fallback, one rerun, and system-available-first / managed-ready-later regressions pass.

## Blocked by

- [02 — Install Contract and Agent Environment Injection](02-install-contract-and-agent-env.md)

## Verification

All done on this machine's macOS arm64.

- Install a system LibreOffice on this machine as the test subject. Simulate managed mode with a test install record pointing at it; simulate unmanaged mode by removing the environment variable.
- Add tests in the upstream plugin repo's testing style, and run the three modes with real Word, PPT and Excel samples.
- LOP-22: first open the system LibreOffice UI, then run two conversions concurrently; check that the user's default config directory is unchanged before and after the test.
- Record each mode's command output and artifacts as evidence attached to the completion record.

## Comments

### 2026-10-28 — Local Implementation Done, Real Acceptance Blocked

- Commit: this ticket's implementation is not yet committed. The upstream baseline is `6fc732bae4f8fd498834aff9ce9b54e399188d32`, and this repo's working branch has merged integration commit `52f68a5f029`. Stable-version and GUI verification are incomplete, so it stays `in-progress` with uncommitted changes.
- Upstream adds `plugins/spreadsheets/scripts/zcode_libreoffice.py`, an independent config template and the invocation contract; Excel recalculation switches to the unified script. The source plugin, manifest, marketplace, UI package and build marker sync to the to-be-released version `0.2.2`. The migration of the other three document plugins and importing into this repo still belong to 08.
- The old script wrote the macro to the default config directory, on Windows also wrongly used a Linux path; it also treated exit code 124 as success. A controlled subprocess reproduced 124 followed by success output; the new path fails explicitly and keeps the original file, and the default macro directory is not created. The new path only accepts a macro success receipt and forbids input-document macros and automatic external-link updates.
- Managed-first, system minimum-version filtering, unmanaged install guide, independent profile, Chinese and space-containing paths, usage markers, delete/reinstall interleaving, cancel and timeout, and invocation-argument override protection already have script regressions. The Windows query tests use a controlled platform boundary, prefer `soffice.com` and handle uppercase environment variables; this does not mean it ran on Windows.
- Spec 01 is updated first, then the unified script boundary is implemented; the minimum system version `26.8.1` is still a candidate pending verification. The resource view obeys 02's `resourceBasePath` contract, and deletion admission strictly follows the order of checking the gate first, then re-reading identity.
- Verification passed: this repo's `pnpm typecheck`, `pnpm lint` (172 pre-existing warnings, 0 errors), `pnpm architecture:check --changed`; upstream affected scripts 17/17, Python syntax check, plugin directory validation (36 plugins), packaging regression 3/3 (including two-archive consistency). No desktop E2E was run.
- During packaging, Python import caches were found to get packed into the ZIP; a regression was added and `__pycache__`, `.pyc`, `.pyo` are excluded; no local bytecode was carried in. The Spreadsheets UI build and version staging are done; one full UI build failed at the unrelated openpencil storybook dependency integrity check, that build was stopped and the unrelated generated directory restored.
- Limited run evidence: the existing LibreOfficeDev, with a simulated managed record, concurrently converted real DOCX/PPTX into one-page PDFs each; after the calls the temp profiles and usage markers were cleaned, and the default user config remained non-existent before and after. But Chinese was shown with missing glyphs and the macro produced no receipt (vnd invocation timed out; a direct macro call exited 0 still without a receipt). No Basic ScriptProvider was found in that bundle's service registry; the failure cause and template execution must still be rechecked on the official stable version, and this dev-version result cannot be taken as acceptance passed.
- Unverified and blocked: the install permission for system LibreOffice has not been received; the official stable version's three modes, real formula cache and error recognition, concurrency isolation with the user's GUI open, minimum-version basis, Chinese effect, and actual Windows/Linux runs are all incomplete. No system software install, upstream push or push of this repo was performed.

### 2026-10-28 — 08 Cumulative Migration Supplement

- 08's uncommitted source adds unmanaged old/dev version compatibility, SIGTERM wrap-up for the PDF/XLSX CLI, and cancel protection between OS subprocess creation and handle return.
- New and existing run regressions total 24/24 pass; real stable-version acceptance is still blocked. 08's cumulative source and patches govern; it must no longer be overwritten back to 07's early snapshot.

### 2026-10-28 — Review Fixes and Cancel Regression

- When the POSIX controlled launcher exited first while the child still held the pipe, the old cleanup branch skipped the process group and deleted the invocation marker and profile too early. The public async entry's timeout and cancel cases first reproduced the failure, then verified termination by this invocation's process group and cleanup after the pipe closes; neither timeouts nor fixed waits are used as evidence of exit.
- When the install record was valid but the entry lacked execute permission or was malformed, the old implementation leaked the launch error and masked a valid system program. Now only process-creation failure falls back, releasing the managed usage marker first; document-processing failures are not retried. Regression also covers cancel during fallback and independent profile cleanup.
- Python 3.9's existing task propagation loses the `CancelledError` message, so SIGTERM wrongly returned 130. The old source TREE's public PDF CLI reproduced it; the CLI owner keeps the signal reason outside the event loop, and the public CLI regression confirms returning 143 after cleanup completes.
- Upstream Python 3.12 run regression 30/30 passes; Python 3.9 helper regression 23 items pass, 1 skipped for missing openpyxl. The Windows launcher-exits-first scenario is still not fully solved: `taskkill /T` depends on a live root process, and this round did not introduce a Win32 Job Object; this is a known ownership limitation, not merely an unrun test.
- The blocking of real stable version, GUI, Chinese and formula acceptance is not lifted; status and the uncommitted requirement are unchanged. The current source and digests are governed by 08's import record.

### 2026-10-28 — Official Stable-Version Real Acceptance and Fixes

- The official 26.8.1 DMG passed GPG with the pinned full fingerprint; the program actually reports LibreOffice 26.8.1.1. The managed, system fallback and unmanaged modes, plus the not-ready prompt, Word/PPT/PDF, old DOC to DOCX, formula cache and errors all have real artifacts. The minimum system-fallback version 26.8.1 is based only on this machine's macOS arm64; the unmanaged old-version compatibility rule is not tightened.
- The template used the Basic reserved word `output` as a variable; the GUI explicitly shows "Symbol expected", and headless invocation therefore timed out. After a real CLI red regression only a rename to `receiptStream` was made; the actual SUM cache is 5 and `#DIV/0!` is correctly reported as a formula error.
- The default headless backend did not recognize system PingFang; this round's macOS subprocess defaults to native `osx`, preserving an explicit caller choice. The original Always=false did not participate in PDF substitution; switched to the VCL missing-font candidate table; real output keeps PingFang, and missing SimSun/SimHei use the bundled Noto serif/sans-serif respectively. No system fonts were installed.
- Some pyc timestamps in the official DMG no longer match the source. The old path invoking the official Python macro would rewrite signed files; after a real red regression, this LibreOffice subprocess is forbidden from writing bytecode. After the fix, codesign is valid before and after application, with no signature deleted, re-signed or check lowered.
- The new pinned-target record address has been merged with 03. With the system GUI open, two real conversions ran overlapping, profile/usage independent and cleaned afterward, and the default config content is identical before and after; only the blank GUI opened by this task was closed.
- Upstream regression 36/36 passes, 4 of them using the signature-verified official program; packaging 3/3 and 36-plugin validation pass. Source TREE `faf055a9b621b804b150f562482c8e7ae828173b` is an uncommitted source, not a commit. The four helper/template copies are byte-identical.
- The implementation still awaits main integration's final CLI check and commit. The Windows launcher-exits-first subtree ownership limitation, native PowerShell and other-platform runs remain listed in 12. Real evidence is kept in this round's resources runtime-acceptance, red-green regression, font rendering and signature logs.

- This round also used the existing headless-only dev version to reproduce the compatibility regression of blindly choosing the native backend, which now selects osx only when a native plugin really sits beside the program. The real compatibility regression passes; it does not count as official stable-version acceptance. The final upstream 36 include 4 official stable-version runs and 1 existing headless-version compatibility.

### 2026-10-28 — Final Local Acceptance Close-Out

- The upstream implementation was committed locally as `2c549e1da220d26ce92cfdbe7648e945ee2c27df`, and the commit TREE is exactly identical to the source that passed 36/36 regression. The official stable version's three modes, macro receipt, formula cache and errors, Chinese fonts, GUI concurrency and before/after signature checks have passed. The necessary local acceptance is complete; Status becomes done. Windows subtree ownership and other-platform runs are still recorded by 12 and do not count as passed.

### 2026-10-28 — Final Commit Record

- Main integration commit: `8d5b8529d7d9b42db91fedb561f6a330ca54810d`; upstream commit `2c549e1da220d26ce92cfdbe7648e945ee2c27df`. Final source audit, root checks, CLI checks and the 87/87 intersection engineering checks pass; nothing was pushed or published.
