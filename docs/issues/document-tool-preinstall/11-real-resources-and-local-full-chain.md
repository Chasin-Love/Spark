# 11 — Connect Real Resources and Accept the Full Local Chain

Status: in-progress

## Parent

[01 — Desktop Document Tool Preinstall: LibreOffice](01-libreoffice-preinstall.md)

## What to build

Hand the resource packages to the resource publisher for CDN deployment, then write the real addresses into the built-in catalog. On this macOS arm64 machine, verify the full flow from background preparation to document delivery with real resources.

- Hand 09's macOS arm64 resource package, and the other packages 10 already produced (if done), to the resource publisher together with the verification info for deployment.
  After deployment, write the real addresses (two CDNs, domestic and overseas), sizes and SHA-256 into the App's built-in catalog.
- Run the full flow against the real CDN on this machine: background preparation → original session resumes → Word, PPT conversion → Chinese rendering → Excel recalc → system-version fallback → not-ready prompt → switching the target version.
- Update the "dependency boundary" of the document official-plugin specs: on desktop local, LibreOffice is provided by the preinstall feature; other dependencies stay as they are.

## Acceptance criteria

- [ ] Real CDN downloads succeed; when the primary CDN is unreachable the backup CDN works.
- [ ] LOP-16: the session has started and the Bash snapshot is established before installation completes; when the user says "continue", the original session uses the managed version without a restart; once the managed version is ready the system version is no longer used.
- [ ] LOP-17, 18: the not-ready prompt is correct; when only a system version exists it is used and explained, and the dialog does not show the system version.
- [ ] LOP-19 (macOS arm64): conversion completes under a non-admin user directory, in file paths with spaces and Chinese characters.
- [ ] LOP-20, 21, 22: conversion artifacts, Chinese rendering and Excel recalc are correct; they do not interfere with the user's own LibreOffice. Visual evidence is kept.
- [ ] LOP-23: preparation fails after switching to another target version, or existing calls are still running, without breaking old resources or in-flight calls; new calls do not use a half-finished or old managed version.
- [ ] Evidence records the App version, resource version, and system and architecture. Spec 01's status stays incomplete until 12 completes.

## Blocked by

- [05 — Download Faults and Network Policy](05-download-faults-and-network.md)
- [06 — Delete, Old-Version Cleanup and Storage Ownership](06-delete-cleanup-and-storage.md)
- [08 — Migrate the Four Document Plugins and Import Them into This Repo](08-migrate-document-plugins.md)
- [09 — Official Package Converter Tool and macOS arm64 Resource Package](09-converter-tool-and-macos-arm64-package.md)

## Verification

All done on this macOS arm64 machine.

- External cooperation needed: real-chain verification can only start after the resource publisher completes CDN deployment; before deployment only the locally executable parts are done, with blockers listed.
- Code checks: `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`.
- Automatable parts use Desktop E2E (real resources, provider replay driving the original session to continue); document results use real sample conversions, saving artifact screenshots and files as evidence.
- The completion record states which scenarios were verified by automation and which were manual checks; unrun checks are not recorded as passed.

## Comments

### 2026-10-28: Local Candidate Assembly Begins

- Starting point is integration HEAD `24ed016af5caaaecf64d1e40be3ecebabe745e38`. First complete the limited-resource candidate assembly, publish-input engineering regression and dependency-boundary records; the real CDN is not deployed yet, so no sample addresses, versions or digests are filled in and this ticket is not closed.
- The publishing tool and App catalog reuse the shared pure-resource assembly contract. The first version had Main pass a region-priority boolean; that wiring has been replaced by the "authorized static-target assembly" record below. Main stores no preinstall state and adds no Agent env vars or protocol.
- Verification seams follow the confirmed scope: the red→green engineering regression of the publishing tool's public entry, and the pending E2E of the desktop public flow. The desktop replay waits for 06 to release its exclusive window.
- 09/10's real signing, resource conversion and 07/08's official stable-version conversion, macro, Chinese and GUI acceptance are still blocked by install permission; downloading official inputs does not equal having publishable resources. This round installs no software and does not mount or execute unsigned official packages.

### 2026-10-28: Local Scope Complete, Real Resources Still Blocked

- Merged 06's `13cc602d4bc`. The local delivery is only the limited candidate schema/pure assembly, publish-input validation, empty-catalog wiring, valid locale and startup boolean, pending empty-resource cases, plus the contract and dependency boundary. No real or sample resource entries were added; the 05 downloader, install records and Agent protocol are unchanged.
- Publish entry red→green: the old implementation rejected the region group, finally 5/5; together with the existing publish CDN/build-switch engineering regression, 29/29. Final root typecheck, lint (172 pre-existing warnings, zero errors), architecture (zero violations), E2E typecheck, three fixture checks, changed-code formatting, diff and link checks passed.
- Local macOS arm64, App 3.16.3: in `desktop-e2e-20261027221922654-p45813-6a0c787fbafac9c4` faults and the tracer singleton each passed; that batch was 2/3 overall and cannot be treated as a full pass. After the test bridge's top-level null return for empty was collapsed into undefined, it was changed to an object preserving the original evidence, and `desktop-e2e-20261027222339271-p49687-f806a0d22259eed3` empty-catalog singleton finally 1/1 PASS. The public snapshot is not-installed, `target=null`, with no download action and a successful chat; init logs show no preparation phase. Screenshots checked; all candidates still pending, none promoted.
- The earlier `desktop-e2e-20261027221712217-p42545-d989467f065d5ca6` failed only in beforeAll because the replay argument lacked the repo-relative prefix; the original log is kept and does not count as product-regression evidence.
- External handoff evidence is kept in the coordination directory's `11-handoff.md`, `11-*.log` and `evidence-ticket11/`; it includes success screenshots, public facts, the original mixed batch and failure records. This round installed no software, mounted or executed no unsigned official package, and pushed or published nothing.
- **Still blocked**: as of 09/10 there is no signature-verified-and-converted, acceptance-complete official resource archive, size, digest or provenance record, and the publisher has not deployed the real domestic/overseas CDNs. 07/08's official stable Word/PPT/PDF, Chinese, macro receipt/formula cache, system-fallback minimums, GUI coexistence and real target switching are all incomplete. So this ticket stays `in-progress`, all real-chain acceptance items remain unchecked; 12 stays `ready-for-human`, with no other-platform run verification executed.

- Standalone local assembly commit: `8ff18ab8d151a82147e4afc0e42cf9dd0ed8cc1f`. This commit contains none of 07/08/09/10's unaccepted features or resources; it only proves the local scope above is complete and does not change this ticket's blocked status.

### 2026-10-28 — Static-Target Assembly After Authorization

- The user explicitly approved GnuPG, official LibreOffice, msitools installation and the target-identity recording plan; the "install permission blocked" note above only records the earlier stage and cannot keep serving as this round's blocker. Real-resource and document acceptance are updated by this round's 07–10 handoffs; the real CDN is still not deployed.
- After the P1 fix, once Main obtains this App's valid locale, it assembles the static manifest in one pass through the shared pure function; the Host and the preinstall worker of the same App run use the same target config, and the worker's re-pull reuses that config. Main only stores the static startup config and the process lifecycle, no install business state.
- The Host-injected fixed address carries the current target identity, so an ordinary chat no longer waits for preinstall-directory initialization. With no publish target it still uses the explicit unavailable address and does not read the old root-level record; the built-in catalog stays empty, not padded into production resources with local samples or raw installers.
- This section only aligns the assembly contract already verified by the P1 candidate; it does not mean the real CDN, 07–10's final resource/document acceptance, or 12's other-platform runs are done. This ticket stays `in-progress`.

### 2026-10-28 — Real-Resource Loopback Candidate Begins

- Using the full integration baseline and the final unified helper, add the local real-resource singleton in a standalone worktree; the old 07/09 individual patches are not used.
- Serve the real archive with a test-only manifest/HTTP fixture, with installation performed by the existing App owner. Establish the Bash snapshot and phase artifacts first, then publish the install; when the user continues, the current target absolute path is used through the actual versioned plugin cache.
- Python/openpyxl and samples are provided by the test environment. The system LibreOffice may still be visible; the initial phase only asserts the managed record is not published, and does not claim LOP-17/18 from that.
- No new product states, auto re-runs or production resource entries. The real CDN still waits for external deployment, so this ticket stays in-progress.

### 2026-10-28 — Real-Resource Loopback Singleton Passed (Does Not Mean CDN)

- Replay `desktop-e2e-20261028011056929-p48198-b58e73337180366d`: macOS arm64, App source version 3.16.3, Electron 44.7.0, 1/1 PASS. In dev mode `app.getVersion()` returns the Electron version, so that value in the evidence is not treated as the product version.
- This machine's HTTP streaming serves the signature-verified, converted `libreoffice-26.8.1-darwin-arm64-r1.tar.gz` raw bytes: 330995379 bytes, SHA-256 `ee7e0a35855da07aa759fb5d587b84de1856d3de977b40b7173d783580b3db5c`. The App downloads only once and actually completes verification, extraction, run checks and publishing of the current-target record; the production catalog is unchanged.
- **LOP-16's local-chain part**: before the install was published, the real Agent Bash had already established a shell snapshot and written phase records, DOCX/PPTX input digests and a no-cache formula workbook. After publishing, no new model request or automatic execution occurred; when the user continued, the session ID, fixed target address, snapshot and input digests stayed unchanged. The unified helper of the actual versioned documents/presentations/spreadsheets plugin cache matched the import-source digest, choosing the current managed program's absolute path.
- **LOP-19/20's part in this case**: resources are installed in an isolated user directory, and actual document paths contain Chinese and spaces; Word and PPT each output a 1-page PDF, and key Chinese text checks passed. Both final PDFs were rendered to PNG and checked page by page, with readable Chinese, no missing-glyph boxes and no cropping. This case does not independently prove the full matrix of font-source selection.
- **LOP-21's part in this case**: the isolated macro of the unified helper was triggered through the distributed `xlsx.py recalc`; with no initial cache, `SUM(A1:B1)` got cached value 5, and `1/0` got `#DIV/0!`. The error scan accurately reported Sheet!D1, 1 error and 2 formulas, with expected exit code 1; this is not an environment failure. After all processing, `codesign --verify --deep --strict` passed.
- Root typecheck, lint (172 pre-existing warnings, zero errors), architecture (zero violations), E2E type and fixture contracts, and 33 affected engineering checks passed. The streaming-fixture engineering check went red then green. The first run `desktop-e2e-20261028010731524-p45216-43b69cb2537176ff` aborted because the candidate mistook the downloading phase for a status; per the run log it was changed to preparing status plus downloading phase, with the original evidence kept, not a product defect.
- External evidence directory tag `resume-real-loopback`: contains full replay logs, network records, install events, same-session facts, real document and formula artifacts, macro call results, signing results, App screenshots, PDF page images and incremental patches. Sources/cases remain in manual-review/pending, not promoted, not counted as formal coverage; this case depends on the full uncommitted baseline and is committed uniformly after the integrator merges it, without sneaking inherited changes into a separate commit.
- Python/openpyxl/pypdf were provided by the test environment, nothing new installed. The system LibreOffice was not modified; the not-ready prompt, system fallback, GUI coexistence, other target switching and other OSes are outside this case's pass scope. The real CDN and primary/backup CDN switching still wait for publisher deployment; this ticket stays in-progress, and 11 or 12 are not closed from this.

### 2026-10-28 — Final Commit Record

- The verified local chain and real loopback are committed: `8d5b8529d7d9b42db91fedb561f6a330ca54810d`. The real-package case passed 1/1; the final 87/87 engineering checks passed. The engineering test had previously treated the client finishing reading the HTTP body as the server pipeline being done; the actual file-close gate reproduced that timing gap; the assertion now waits for the public completion status, with the fixture and product unchanged. The real domestic/overseas CDNs are still not deployed, Status stays in-progress, and all candidates remain pending.

### 2026-10-28 — Supplementary Acceptance for Fallback and Anti-Sticking

- Real-package replay `desktop-e2e-20261028081619096-p39234-970c0943043a4412` 1/1 passed. A discoverable system 26.2.6.3 was placed in an isolated HOME, and before installation the distributed helper's check was actually called, confirming source=system; after the target was published, auto-preinstall was turned off, and the original session still switched to managed 26.8.1. Word/PPT, SUM=5, #DIV/0! and the signing check passed, then the real installation that had run was deleted through the UI.
- This replay used `SPARK_E2E_LIBREOFFICE_SYSTEM_APP` pointing at the signature-verified existing .app, read only by the test; it also specified the existing Python, samples and resource artifacts. The WDIO wrapper is not overridden by `this.timeout`; the timeout argument passed through the script argument separator also did not take effect. Finally the existing `SPARK_E2E_MANUAL_REVIEW_HOLD_MS=300000` was used to align the outer budget with this case's 420-second budget, without changing test-status judgment. The earlier 120-second truncation records are all kept and do not count as passes.
- Local HTTP still does not mean CDN. The standard-user account, the fully signed asar full package, other OSes and the uncovered font-name matrix remain listed separately; this round does not close 11 or 12 from that.

- Final supplementary run `desktop-e2e-20261028100412567-p60573-d91a4f7331e33bad` 1/1 PASS, about 223 seconds: after force-quitting mid-extraction it recovered to not-installed without auto re-download; manual retry completed two real-package downloads in total; same-session switching, turning off auto-preinstall, document/formula/signing checks and the real deletion all passed.

### 2026-10-29 — Taken Over by a New Ticket

- Remaining work is taken over by the new ticket for generalizing preinstalled tools: the local real-resource full chain is owned by [12](../preinstalled-tools/12-macos-arm64-full-chain.md); real CDN deployment and the built-in catalog by [14](../preinstalled-tools/14-release-cdn-and-catalog.md). This ticket's status is unchanged.
