# 04 - Keeping old versions on upgrade and startup cleanup

Status: done

## Parent

[Preinstalled tools](../../preinstalled-tools/README.md)

## What to build

After an App upgrade, only tools whose resources changed re-download. Until the new version is ready, the Agent keeps using the old version; a later App startup deletes the old version. The dialog shows both the in-use version and the target version. The rules are in the spec's [Upgrade](../../preinstalled-tools/README.md#upgrade) and [Startup cleanup](../../preinstalled-tools/README.md#startup-cleanup) sections.

- **State**:
  - Each tool gains `installed`.
  - The `status` rule: when the installed one is the target, or there is no target but an installed version, it is `ready`; a target not installed is `not-installed`, in which case an old version may be installed.
- **Upgrade**:
  - When the install record differs from the target, auto-preinstall on means queue preparing the target; off means waiting for the user to click 更新 (Update).
  - During preparation the entries still point at the old version. At publish time, atomically replace the install record first, then rewrite the entries.
  - When the new version's preparation fails, the old version keeps working.
- **Startup cleanup**:
  - On a real App startup, each tool keeps only the version directory the install record points to. Other directories get a process-occupancy check before deletion; if occupied, they are kept for later.
  - After the preinstall process crashes and restarts, this step is not executed.
  - Tools no longer in the current catalog: revoke their entries, then delete all their directories by the same rule.
- **Cards**: implemented per the spec's display table:
  - An 可更新 (update available) label, and 正在使用版本 {current}… (using version {current}...).
  - 更新 (Update) and 删除 (Delete) buttons.
  - The no-target-but-installed case.
  - While preparing or after preparation failure, also show the in-use version.

## Acceptance criteria

- [x] After changing only one tool's `resourceId` in the test catalog and restarting, the result matches PT-17:
  - Only that tool downloads; the others do not.
  - During preparation, Agent calls still use the old version.
  - After publishing, it switches to the new version.
  - The next startup deletes the old version directory.
- [x] When the new version's preparation fails, the old version keeps working; the card shows both the failure reason and the in-use version.
- [x] When the old version directory is occupied by a process, startup cleanup keeps it and deletes it on the next startup.
- [x] A tool removed from the catalog has its entries revoked and its directories deleted.
- [x] After everything is ready, restarting and switching workspaces triggers no download (PT-02).
- [x] After quitting mid-download and starting again, staging is cleared (PT-06).
- [x] Release and preview versions never overwrite each other (PT-20).
- [x] After clearing all data, the preinstalled resources remain and show separately on the storage page (PT-21).
- [x] The clear-data and release-isolation candidates are rewritten to the new contract and replay-passed, still pending review.

## Blocked by

- [03 - Multi-tool contract, serial preparation, and per-tool deletion](03-multi-tool-contract-and-queue.md)

## Verification

- Root `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, plus the affected engineering tests.
- Desktop E2E candidates are replayed on a local macOS arm64 machine, not promoted.

## Comments

- Implementation commit: `04670fc1acbba2b9e53129c0c30a8588c24f994f` (`feat(preinstalled-tools): retain installed versions`). Work started at HEAD `b7df7810732`; integration `b0c377605b6`, containing 06's optional path rewriting and the confirmed general diagnostics spec `2443444cf09`, was merged before completion.
- The install record remains the sole truth; `installed` derives from the owner's valid record. Old entries are kept before, during, and on failure of an upgrade, switching after publish; only a real App startup checks and reclaims non-record versions and tools removed from the catalog, keeping them on process occupancy or when unconfirmable. A worker restart only clears staging/rebuilds entries. The card distinguishes installed from target, supports update, shows the current version on failure, and allows deleting an installed version that has no target.
- Per the confirmed diagnostics requirements, a runtime-check failure stays `runtime`, the existing failure log gains `binaryArch` and `hostArch`, with no per-tool branching and no new minimum-system-version field. The candidate maintains the on-disk log assertion first, then the log implementation. Actual evidence is the small fixture `binaryArch=x64`, the local `hostArch=arm64`, `errorKind=runtime`; this is not real simulated-program run acceptance.
- Required checks pass: root `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`; `pnpm --filter @spark/desktop typecheck:e2e`. Root lint 172 existing warnings / 0 errors, architecture 0 violations. All the above checks reran after merging 06; the owner merge keeps the publish/cancel ordering, 04 resources declare no rewrite, and no wholesale replay with no new behavior risk was mechanically repeated.
- Engineering: `pnpm test:engineering packages/desktop/test/preinstalledToolsFaultServer.test.ts scripts/preinstalled-tools/catalog.test.ts scripts/libreoffice packages/desktop/test/tsupChunkIsolation.test.ts`, 66 items pass after the merge. The new fixture's real execution-path regression failed first (returning only the version) and passed after adding the public `--fixture-location` behavior; that POSIX fixture execution test is explicitly skipped on Windows.
- CLI: the existing `preinstalled-tools.test.ts` 3 items pass, verifying production/preview/development three-identity resolution with independent directories and the fixed entries taking effect within the same session; `pnpm --dir apps/spark-cli typecheck` 33 tasks pass (Turbo cache hit), `lint` is 0 errors / 71 existing warnings, 9 accepted as-is upstream line counts. No CLI product logic changed.
- Desktop (macOS arm64, App 3.16.3): upgrade candidate run `desktop-e2e-20261029082447271-p72955-db636b4e97319490` 1/1 passed. Turn off auto-preinstall first, change one tool's target, then update manually; the real Agent executes r1, r1, r2 in the same session before/during/after publishing respectively. Also asserted: failure keeps the old version, native-process occupancy of the old version, no reclamation on worker restart, App-startup reclamation, staging cleanup after quitting mid-download, entry and directory revocation for a tool removed from the catalog, and display and deletion for installed-but-no-target.
- The `clear-data`, `release-isolation`, `tracer` combined run `desktop-e2e-20261029082815313-p79868-50be83ec2f9506ad` 3/3 passed; resource-clearing boundary, the new installed projection, publish-identity directory isolation, and restart/workspace reuse without duplicate downloads all have assertions. The actual two Apps were development and a real packaged preview; combined with the three-identity resolution tests this verifies the isolation contract, without running a production-package native launch, and this result is not written up as three real App instances running. The existing test-build-forced-preview identity rule is kept, with no bypass added for acceptance.
- Fixture checks for upgrade, clear-data, release-isolation, and rewrite pass; all candidates stay pending, not promoted. Chinese/English x light/dark theme and small-window upgrade screenshots reviewed, with old version/target, buttons, and states all readable; real resources and effects are verified by 12, other platforms by 13.
- The first upgrade run `desktop-e2e-20261029081724695-p59731-0084089fb8355bb2` failed in the occupancy scenario: the E2E restart helper's HOME scan swept the pre-created native holder into old-process reclamation. An isolated runtime probe proved the holder was selected even without an App ancestry; changed to create the occupancy after the exit barrier completes and assert the holder survives the new App startup, and the rerun passed. No product occupancy rule was modified; the raw failure records and root-cause evidence are kept.
- Environment notes: two offline frozen installs hit the existing pnpm temp esbuild directory rename ENOENT; dependencies/lockfile unmodified, and existing tools are all executable. The first root typecheck failed because the new worktree lacked the generated CUA dist, and passed after running `pnpm build:cua`. All failure logs are kept.
- The 5 ordinary text conflicts from merging 06 have three-way evidence saved and checked: case/matrix keep both sides; CONTRACT drops the stale unimplemented note; engineering regressions take the union; wdio keeps both the rewrite-specific route and the upgrade/tracer dual-tool route. My temporary autostash was safely cleaned up by the main agent via exact SHA and stable-time references.
- The diff, competitor-word, new-doc-reference, and candidate-path checks pass; the opensource reminder contains only the existing coverage matrix's private-signing and root-package internal-process items. All raw success/failure artifacts and verification logs are saved to this task's dedicated artifacts directory under 04, so later worktree cleanup does not affect the evidence.
- Not verified: production-package native launch; native Windows/Linux desktop, Windows entries, and real simulation (13); the five tools' real resources and the full document-conversion chain (12).
