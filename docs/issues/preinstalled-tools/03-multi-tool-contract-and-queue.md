# 03 - Multi-tool contract, serial preparation, and per-tool deletion

Status: done

## Parent

[Preinstalled tools](../../preinstalled-tools/README.md)

## What to build

The preinstall process manages multiple tools by catalog. Each tool can be downloaded, canceled, and deleted independently; multiple tools are prepared one at a time in catalog order; the dialog shows one card per tool. Once done, adding a tool to the catalog needs no changes to the pipeline code.

- **Contract**: implemented per the spec's [Catalog and resource manifest](../../preinstalled-tools/README.md#catalog-and-resource-manifest) and [Process and state](../../preinstalled-tools/README.md#process-and-state) sections.
  - The catalog is the tool list. The resource manifest contains `platforms`, `binaryArch`, `archive` (download addresses only accept `downloadUrlsByRegion`), `installedSizeBytes`, `requiredFiles`, `entries`, `runtimeChecks`. Implement all catalog validation rules.
  - The installation record lives at `tools/<toolId>/installation.json`, containing `requiredFiles` and `entries`.
  - State is `{autoInstallEnabled, tools[]}`. The commands `prepare`, `cancel`, `delete` carry a `toolId`.
  - Out of scope for this ticket: the `rewrite` field ([06](06-install-rewrite-and-resign.md)), the `installed` state and upgrade ([04](04-upgrade-and-startup-cleanup.md)), and the "Agent uses preinstalled version" switch ([05](05-agent-use-switch.md)).
- **Wiring**:
  - Main reads the built-in catalog, picks resources per platform for each tool, and orders download addresses by region rules. The built-in catalog keeps this round's five tool descriptions, ordered per spec; each tool's `resources` are empty, with no unpublished resources included.
  - The E2E override variable is renamed `SPARK_E2E_PREINSTALLED_TOOLS_CATALOG` and is only read when the E2E build switch is on.
- **Preinstall process**:
  - One owner per tool, reusing the existing install transaction. One global serial queue; a queued tool's stage is `queued`.
  - Cancel affects only that tool: abort it if executing, remove it if queued. Delete runs after the tool's in-flight operation ends.
  - Runtime checks run through entries and support `${INSTALL_DIR}`, `${INSTALL_DIR_URL}`, `${CHECK_TEMP_DIR}`, `${CHECK_TEMP_URL}`. Entries are generated from the entry definitions in the install record, replacing the LibreOffice parameters hard-coded in 02.
  - Remove these mechanisms: caller marker directories, delete gates, delete intent records, `installationId`, the legacy root-level record, and the runtime archive identity check. The identity check moves to packaging; see [07](07-packaging-common-and-libreoffice.md).
  - Each initialization clears every tool's staging. The "keep only the directory the record points to" startup cleanup is implemented by 04.
- **Dialog**:
  - Render cards by `tools[]`. The tool name, purpose, the queued copy "Waiting for other tools to finish preparing...", the delete confirmation title "Delete {name}?", and the occupied hint are all shown per tool.
  - The five tools' purpose copy is written from each tool spec's "purpose" section. Suggested as follows, adjustable in review:
    - Python: runs document-plugin scripts and provides spreadsheet, Word, and PDF processing libraries
    - qpdf: PDF splitting, merging, encryption, and repair
    - Pandoc: reads the contents of Word documents
    - Poppler: PDF-to-image conversion and text extraction
    - LibreOffice: document-to-PDF conversion, PPT conversion, and spreadsheet formula recalculation (carried over)
- **Test catalog**: E2E uses small fixture resources with two real `toolId`s to verify serial preparation and per-tool isolation.

## Acceptance criteria

- [x] Engineering tests prove catalog validation rejects: duplicate `toolId`, multiple resources for the same platform, duplicate entry names, an entry target not among the required files, and an explicit download list.
- [x] Starting from a clean directory, the two test tools prepare in catalog order, with only one downloading at a time (PT-01).
- [x] Canceling one tool stops only it, the queue continues with the next, and a retry downloads again (PT-05); repeated clicks trigger preparation only once (PT-07); late old messages do not overwrite newer operations (PT-08). E2E only proves cancel aborts the old request and a back-to-back retry proceeds independently; a late old message at the owner layer was not constructed separately.
- [x] Each kind of failure shows its corresponding copy and leaves no half-made entry (PT-09); proxy and fallback CDN behavior is unchanged (PT-10).
- [x] One card per tool, and closing the dialog does not interrupt preparation (PT-11); Chinese and English, dark and light themes, small windows, and keyboard operation all work (PT-12).
- [x] When the catalog is empty or the current platform has no resources, the card shows "This tool is not available in this version yet.", with no download request (PT-24). An initialization failure shows a retryable state and the process does not restart repeatedly (PT-25). After the preinstall process crashes it is relaunched without auto-downloading (PT-22). The remote-workspace hint is unchanged (PT-19).
- [x] Deleting one tool affects only its own entries, record, and directory.
- [x] The six candidates tracer, controls, faults, empty-catalog, startup, and remote-context are rewritten to the new contract, replay passes, and they remain pending review.

## Blocked by

- [02 - Agent uses LibreOffice through a fixed entry directory](02-agent-bin-entry-libreoffice.md)

## Verification

- Root `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, plus the affected engineering tests.
- Cross-process messages, preload, and settings are all schema-validated; check all three sides.
- Desktop E2E candidates are replayed on a local macOS arm64 machine and are not promoted.

## Comments

- Implementation commit: `ee766fb7e39a4f331fdf605910ee127b0edbbef0` (`feat(preinstalled-tools): prepare catalog tools serially`). Work started at HEAD `e4dcf2080da`, and integration branch `6eff4fbbf02` (including 08) was merged before completion. Worktree baseline check and freshness pass.
- Catalog, state, and commands are generalized; each tool uses a fixed release point with its own owner, and preparation shares a serial queue. Public entries and runtime checks share the entry definitions in the record, and runtime checks run in the final version directory; the runtime archive identity check, caller markers, delete gates, and delete intent records are removed. The old LibreOffice packager temporarily uses the producer-only schema inside its directory to stay buildable during ordered implementation; 07 removes this transition when migrating and does not restore the old App protocol.
- Required checks pass: root `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`; `pnpm --filter @spark/desktop typecheck:e2e`; CLI `pnpm --dir apps/spark-cli typecheck`, `pnpm --dir apps/spark-cli lint`. Root lint 172 warnings / 0 errors; CLI lint 71 warnings / 0 errors, 9 accepted as-is upstream line counts; architecture 0 violations.
- Engineering: `pnpm test:engineering scripts/preinstalled-tools/catalog.test.ts packages/desktop/test/preinstalledToolsFaultServer.test.ts scripts/libreoffice packages/desktop/test/tsupChunkIsolation.test.ts`, 63 items pass. The catalog and multi-tool/real-resource fixture changes each had failing regressions first, then passed. The CLI adapters' `preinstalled-tools.test.ts`, `libreoffice-entry.test.ts`, `document-python-entry.test.ts` total 16 items passing; the old CLI manifest/path assertions actually produced 2 failures and 1 pass before migration, and all pass after updating to the new contract, with no CLI product logic changed.
- The six pending candidates' fixture check and macOS arm64 replay pass, App 3.16.3: tracer first run `desktop-e2e-20261029065729459-p16013-b88b99c92df13ba3`; the run that adds active cancel, queue continuing after auto-preinstall is turned off, and public qpdf entry execution `desktop-e2e-20261029071436648-p50458-8cb108a089f579a3`; controls/faults/empty-catalog/startup combined run `desktop-e2e-20261029070743770-p39766-096451673079f4e8`, 4/4; real SSH remote-context run `local-docker-20261029071659-f4752d`, 1/1, the Linux arm64 Agent's AVAILABLE and preinstalled PATH both absent, and the temporary container has been deleted. All candidates remain pending, not promoted.
- Reviewed the screenshots of multi-card queueing, five cards without resources, Chinese and English, dark and light themes, and small windows; controls keeps the keyboard, late-response, publish-failure, dynamic-progress-bar, and reduced-motion assertions. faults keeps the disconnect, validation/decompression/runtime failure, disk space, proxy/CA, candidate order, legacy record/entry retention, and staging cleanup assertions. Unsupported platforms are wired by Main as `target:null`, corresponding to PT-24's "not available yet" and zero downloads; legacy archive-identity errors are not treated as platform-compatibility evidence.
- Failed first attempts are also kept: the first offline dependency install hit a pnpm temp-directory rename ENOENT and succeeded on rerun in the original directory; the first typecheck round found a legacy state assertion and naming conflict, fixed; the first architecture round found the contract over 300 lines and passed after splitting schema declarations from cross-field validation; the batch run `desktop-e2e-20261029070140983-p23309-becbf58f6e110638` matched 0 cases because the brace wildcard was split by a comma, and passed after switching to an explicit path list. CLI typecheck initially did not run because the nested workspace PATH lacked the turbo installed in the root directory; after temporarily adding the root `node_modules/.bin` to that command's PATH, 33 tasks passed, with no dependency or lockfile changes.
- Unverified and follow-up scope: native Windows/Linux desktop and Windows `.cmd`, Git Bash behavior (13); the five real resources and document effects (12); upgrade/startup reclamation (04), the per-tool switch (05), path rewriting (06). The delete, clear-data, release-isolation, and real-loopback candidates have synced the type/path-affected parts of the new protocol; this ticket did not replay their full follow-up scenarios, left to 04/12 for verification. Small fixtures do not prove real-resource compatibility.
- The diff, documentation-link, and competitor-word checks pass. The opensource reminder still reports the existing coverage matrix's private-signing and package.json internal-process items; nothing of that kind was added. The source and full success/failure run artifacts and verification logs are kept in this task's dedicated artifacts directory under 03.
