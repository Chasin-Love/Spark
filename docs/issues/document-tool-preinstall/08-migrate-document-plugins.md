# 08 — Migrate the Four Document Plugins to the Unified Invocation Script and Import into This Repo

Status: done

## Parent

[01 — Desktop Document Tool Preinstall: LibreOffice](01-libreoffice-preinstall.md)

## What to build

Make the four official document plugins - Word, PPT, PDF, Excel - all use 07's unified invocation script, and import the new versions into this repo.
Once done, managed failures do not block any system version; with no usable program, desktop users first choose to wait or have the Agent install per the existing guide, while remote and standalone CLI keep the original install guidance.

- In the upstream plugin repo, change the four plugins' docs and scripts:
  - no longer call the `soffice` or `libreoffice` command names directly; uniformly call the unified script instead;
  - when managed is unavailable, explain why and fall back to the system version; when both are unavailable, explain it is not ready and let the user choose to wait or install;
  - unmanaged mode keeps the existing install guidance;
  - cover Office-to-PDF and Word `.doc` to `.docx` conversion.
- Import into this repo per the existing sync process and bump versions. All version sources (package, manifest, Bootstrap, SEA) stay consistent with the cache paths.
- Update expired facts like version numbers in the document-class official plugin spec. The "Dependency Boundaries" section is updated in 11.

## Acceptance criteria

- [x] The four plugins' docs and scripts no longer call LibreOffice command names directly; install guidance is no longer decided by whether the variable exists - desktop lets the user choose first.
- [x] LOP-16 (CLI level): after the session has started and the Bash snapshot is built, write the test install record; the user says "continue", and the original session uses the absolute path from the record, no restart needed.
- [x] LOP-29: the PDF plugin's Office-to-PDF and Word `.doc` to `.docx` both go through the unified script.
- [x] LOP-30: running document tasks in remote or standalone CLI keeps the existing install guidance, never prompting to open local preinstalled tools.
- [x] The existing version-consistency check and seed integrity check pass.

## Blocked by

- [07 — Unified Invocation Script and Config Template](07-unified-invocation-script.md)

## Verification

All done on local macOS arm64.

- Upstream plugin repo: verify the four plugins per its test approach.
- This repo: CLI typecheck, lint and affected tests, including the Bash snapshot and existing-session cases; run the existing SEA version-consistency test and seed integrity test.
- Run the four plugins locally with real sample documents, in an environment of system LibreOffice plus a test install record, recording the outputs.
- Remote behavior (LOP-30) is verified with the existing remote E2E environment or the standalone CLI; when the remote environment is unavailable, verify only the standalone CLI and list remote as unverified.

## Comments

### 2026-10-28 — Local Migration and Acceptance Blockers

- Status stays in-progress, the four-plugin functionality uncommitted. The standalone prerequisite commit `24ed016af5c` only completes the existing visualize manifest/SEA 0.1.1; the original commit `f37223b3a1a` had updated package/Bootstrap without syncing the other visualize content.
- The upstream baseline is `6fc732bae4f8fd498834aff9ce9b54e399188d32`, sourced from an uncommitted source TREE; the current OID and archive digest are in [08-source-import.json](08-source-import.json). A TREE is not a commit or release; all 63 imported files have their blob, mode and source method recorded.
- Spec 01 was updated first, then the LibreOffice-scoped increment imported. The four helper/profile files are byte-identical; the existing office-runtime build, viewer Skill, workspace isolation, licensing and unrelated formula guidance are kept. Target versions: documents/presentations/spreadsheets 0.2.2, pdf 0.2.3; all actual version authorities and required assets are aligned, image-search unchanged.
- The candidate minimum version only constrains the managed system fallback; unmanaged legacy, dev and original install examples are kept. The public CLI regression first proved 7.6 was wrongly rejected, then the branch was fixed.
- PDF conversion only accepts files generated this round, then replaces the delivered copies; regression proved the old implementation would accept a same-name old PDF and allow overwriting the input - both fixed. PDF/XLSX CLI share SIGTERM wrap-up, with controlled real processes proving the old entry would leave child processes, markers and configs behind; the cancel window between process creation and delivery-handle acquisition also went red → green, keeping ownership until the handle is acquired and wrapped up.
- Passed: root typecheck, lint (172 pre-existing warnings, 0 errors), architecture (0 violations); CLI typecheck 33/33, lint (71 pre-existing warnings, 0 errors); upstream run regression 24/24, packaging 3/3, 36-plugin validate; Bootstrap 58/58, SEA 45/45, Bash/executor 17/17, project 52/52. The four viewers keep the office-runtime build; the remote asset contract confirms 28 helper/profile paths and the scripts whitelist.
- The Bash regression writes the record after building the snapshot in the same executor, and the four plugins use the new record's absolute path; removing the environment variable takes unmanaged mode. This item verifies the CLI mechanism and does not replace real stable-version conversion. A seed missing macro config was rejected; container staging keeps templates and excludes Python caches.
- File hash/mode, four-way content consistency, retention boundaries, Python/Bash syntax, doc relative links, format and diff checks pass. The source TREE, archives, cumulative patches and red-green logs are kept in the local coordination directory. No desktop E2E was run; nothing was pushed, no MR created, no software installed.
- Unverified: real four-format/legacy .doc conversion on the official stable version, formula cache and errors, Chinese rendering, GUI concurrency and minimum-version basis, still requiring an install license. Windows/PowerShell, real remote deployment and CDN were not run. 07/08 stay uncommitted due to necessary acceptance blockers; the existing dev version's failure evidence is not counted as passing.

### 2026-10-28 — Review Fixes Re-imported from Upstream

- The four plugins' unified helper was fixed upstream first, then imported byte-exactly; the [source record](08-source-import.json)'s source TREE, archive digest and per-file blob/hash/mode were updated, keeping the original 08 snapshot. The TREE is still not a commit or release; target versions, viewers, build and licensing content unchanged.
- The DOCX/PDF/XLSX Windows check scripts reuse the already-detected `$PyCmd`, supporting the existing `py`, `python3`, `python` selection; with no interpreter they skip explicitly instead of unconditionally running `python`. This machine has no PowerShell; native Windows verification was not run.
- 07's process ownership, startup-failure fallback and Python 3.9 signal regression were imported together. The managed marker only covers the managed program; the system fallback does not keep that marker, and document-processing failures do not auto-retry.
- The ownership of subtrees whose Windows launcher exits first is still a known unresolved item; real stable-version and other existing acceptance blockers remain - no all-platform cleanup or complete acceptance is declared.

### 2026-10-28 — Four Plugins' Real Runs and Source Update

- The canonical helper/templates have merged 03's target-address fix and 07's macro, system-font, missing-font and bytecode write-protection fixes. The TREE and archive digest are in [08-source-import.json](08-source-import.json); all 63 per-file sources and permissions audited. office-runtime, viewers, MCP isolation and licensing boundaries are kept; the not-yet-released documents/presentations/spreadsheets 0.2.2 and pdf 0.2.3 remain.
- The official stable version actually completed Word/PPT PDF export, the PDF plugin's convert.office, real OLE DOC to DOCX conversion, and Excel formula-cache and error scanning. All three modes have public script output; when not ready, each mode's prompt is kept, without attempting to install or call other office software.
- Chinese rendering, GUI concurrency, default-config comparison, invocation-marker cleanup and pre/post-signing results are all kept. The official system test copy was restored to freshly signed content, without changing default file associations or system fonts.
- Upstream LibreOffice regression 36/36, packaging regression 3/3 and 36-plugin validator pass; the four plugins' source archives and the new real-test increments are frozen. The main integration's final CLI/asset checks and commit are recorded by the consolidation stage. Other platforms, native PowerShell and real remote deployment were not run.

- This round also used the existing headless-only dev version to reproduce the compatibility regression of blindly picking the native backend; it now only chooses osx when a native plugin truly exists next to the program. The real compatibility regression passes; it is not counted as official stable-version acceptance. The final upstream 36 items include 4 official stable-version runs and 1 existing headless-version compatibility.

### 2026-10-28 — Final Local Acceptance Closeout

- The upstream source is pinned to commit `2c549e1da220d26ce92cfdbe7648e945ee2c27df`; the [import record](08-source-import.json) keeps the original archive digest, TREE and 63 hash/blob/mode entries, re-audited by commit. Main-integration CLI typecheck 33/33, lint 0 errors, Bootstrap 58/58, SEA 45/45, adapters 4/4 passed; the real App loopback verifies the existing Bash snapshot and original session keep using versioned plugins after install. Status changed to done. Real remote deployment, PowerShell and other-platform runs are still unverified.

### 2026-10-28 — Final Commit Record

- Main integration commit: `8d5b8529d7d9b42db91fedb561f6a330ca54810d`, committed together with 02/03's target-address contract. The 63 sources were re-checked against the real upstream commit; final root checks, CLI checks and the 87/87 intersection project checks pass. Historical dev-version failure and interruption reports are kept, not counted as success.

### 2026-10-28 — Follow-up Fallback Fix Source

- The old test repo was migrated; on the plugin main-repo baseline `cf8ba59d3b4e471de2cfc4c7214501ff1fbc912b`, the existing LibreOffice increment was carried over and this round's fixes completed. The final source commit and TREE follow [08-source-import.json](08-source-import.json), with the 63 hash/blob/mode entries checked one by one; the two XLSX docs' existing standalone content is kept.
- documents/presentations/spreadsheets bumped to 0.2.3, pdf to 0.2.4, with Bootstrap, SEA, package and manifest synced; desktop, remote and container asset manifests follow the existing complete helper/profile contract. All top-level preflight, route and setup guides switched to the new selection logic, still calling the unified script after install.
- The four upstream targets each built and deterministically packaged; the 49 plugin-metadata validations passed. The full marketplace build and all-marketplace packaging are blocked at the unrelated photocraft's Rust 1.95.0/wasm toolchain; its source was not modified and the full checks are not recorded as passing.

- Final source commit `3ffe0f0d53e7c52e98be9bf4225ef0617ebb6c6a`. Upstream 40/40 includes real stable-version runs and failed-attempt artifact isolation; the four helper/templates correspond to this repo's 63 source records. Nothing was pushed, no MR created.

### 2026-10-28 — System Symlink Entry Fix

- Upstream source `583d3759112d8350d93f58cb4848600da590d6b5`; the four plugins keep the system program invocation names, and the resolved path is only used for file validation, avoiding multi-entry dispatch failure. Managed directory validation is unchanged.
- documents/presentations/spreadsheets bumped to 0.2.4, pdf to 0.2.5; the 63 import digests and sources are synced.
- The upstream run regression passed 36 items; then 4 official macOS program acceptances and 1 existing headless-program compatibility acceptance passed separately, covering fonts, recalculation and signing under the symlink entry. Four-target builds and two packaging consistencies plus 49 plugin-metadata validations passed. Native Linux Snap was not run; the same entry-dispatch boundary was verified with real child processes.
