# Session Manage and remote upstream integration

Status: 2026-10-10 project rules and commit check fixes complete, local final re-verification passed; real SSH/phone and cross-system verification pending. Baseline `7c6d6094c6`, merge `e6a09464ca`.
This document covers the old rulings in the virtual project design that conflict with remote grouping, multi-directory, no-project creation and ordering.

## Product contract

- ProjectSidebar, project ownership, pinning, archiving, unread, search and timeline follow session-manage; the old Group system is not restored.
- The project area tiles local and remote projects flat; there is no Host grouping. Remote project rows show the device and connection status; device management still goes through the settings/connection entry.
- Local projects allow 0..n roots. A remote project must select exactly one valid directory at creation; that directory is the sole primary directory, and after creation it cannot be changed, cleared or appended; rename, pin, soft-delete and restore are allowed.
- Remote sessions must have a project first. All remote project-less creation entries are deleted; shortcuts, composer, phone, scheduled creation and the underlying admission must not bypass it.
- Additional directories for remote session creation/restore are empty; same-Host task drags must match the target's sole directory, and addMissingRoot must not expand remote directories. Cross-Host moves are still rejected, and no move changes cwd.
- There are no historical remote multi-directory projects; no automatic splitting, truncation or migration compatibility is implemented.

```text
Sidebar: pinned → projects (local/remote interleaved) → local unfiled tasks
Remote: connect device → choose one directory → save project/entry → create sessions inside the project
Authority: CLI session facts → Host read-only mirror; Host project organization state → UI projection
```

## Sole writer and commit boundary

Continue using VirtualProject.roots and IProjectService. Remote restriction is determined by the assembled ownerHostId; a client-specified local bypass is not accepted; Repository write transactions atomically validate roots, path immutability, task ownership and the execution directory. prepareSession rejects remote requests without a project or without a directory before mkdir/CLI creation.

Display ordering belongs to the existing controller-side sidebar preference, adding a `(hostId, projectId)` order list; do not write the projects.position of multiple remotes. Initialize from the existing order on first use; new/explicitly added entries insert at the head of their display section; rename, refresh and reconnect do not change position; deleting an entry clears the preference. Pinned and normal sections do not drag across sections; offline projects can be ordered. Normal preference sync reuses the same storage event, without creating a second list fact source.

Project content and task ownership stay on the owning Host; the local remote entry only caches name/roots and the explicit-join state. Offline removal only deletes the entry; online deletion soft-deletes the project, not messages. Canceling directory selection creates no project/session; late results are validated against the existing membership/entry versions and connection owner, and must not resurrect entries or steal focus. An invalidated directory only fails that project, creating no substitute directory and affecting no other projects.

Desktop continuous and phone replayable keep the existing shared attachment; Main/relay add no project business state or independent runtime.

## Merge and migration

Continue merging the pinned commit `da486efbbbb2d194ddd70bcf733e687cc765887e` of `staging`, starting from `4595ea353ae254f67f750ec6a81d69d3e5422796`. Project rules and the existing check fixes stay unchanged; absorb the upstream fixes of the CUA workspace package, history-first display, Provider readiness and onboarding records. Cold resume passes both the project-resolved `additionalDirectories` and the persistent message snapshot, keeping the initialization single-flight, failure retry and continuous/replayable boundaries. Remote onboarding records pass the remote Source owner through together with settings and OAuth, without restoring the old Remote Host assembly path or mixing in local records. As-is new source files designated in staging follow the pinned-commit admission rule, and merged/modified source keeps strict checking.

```text
Project/directory validation → persistent history projection → single-flight runtime initialization → allow sending
                                     └─ failure → keep history/draft → explicit retry
```

Grouping and session management are based on this branch; connection, installation, authentication, diagnostics and reconnect adopt upstream. Shared files merge section by section, not whole-file biased to either side. Keep both sides' complete migration IDs, historical SQL/checksum; the differently-named 0004 migrations all execute, no renumbering. CLI 0023 soft-delete/outcome and the upstream Source/remote identity migration are both kept.

When merging the identity migration, the CLI `schema.baseline.sql` synchronously includes `zcode_database_identity(scope TEXT PRIMARY KEY, identity TEXT NOT NULL)`. Upstream has no schema baseline check for this branch; keeping the old snapshot would make the merged `db:schema:check` report `Removed table` on the reverse comparison - the migration did not delete the table. The baseline is generated from the actual migration artifacts by `pnpm db:schema:update`, then `pnpm db:schema:check` verifies old-structure compatibility and snapshot consistency; do not modify historical migrations or turn off the check.

Baseline backfill verification: before the fix `db:schema:check` reproduced the missing table; after the fix, both database structure checks and 8 schema contract tests pass; CLI identity migration, per-table write boundaries and frozen-migration startup - 3 files, 34 items - pass. The 643 module-registration errors in the original merge scope are handled by pinned-upstream as-is admission and own-code module registration; this does not replace typecheck, unit and E2E verification.

## Acceptance

| ID    | Scenario and assertion                                                                                    |
| ----- | ---------------------------------------------------------------------------------------------------- |
| VPR01 | local multi-directory and multiple devices' single-directory projects tile flat, no Host group headers; cross-device/offline ordering persists across reloads, pinning unchanged by sorting        |
| VPR02 | remote zero/multi-directory creation, change/clear/append directory all rejected, project and task tables have no partial writes; rename/pin succeed                     |
| VPR03 | remote project-less session, forged local, additional directory, and move-in with different cwd all rejected; same-directory move preserves cwd and body                 |
| VPR04 | single-directory project creation, first send, shortcut, history restore, scheduled/phone creation all keep projectId/hostId/cwd and empty additional directories      |
| VPR05 | cancel, disconnect, reconnect, directory invalidation, and late responses after entry removal produce no extra project/session/connection, no entry resurrection, no effect on other projects on the same device |
| VPR06 | empty DB, upstream DB and this branch's DB upgrade respectively; migration ledger, body, organization state and isolated identities correct                         |

Write the regression cases before implementing. Run architecture checks, typecheck, lint, affected unit tests, E2E typecheck and project/remote E2E; real SSH and phone shared-host and narrow-screen layout evidence are recorded separately. When cross-system and real environments cannot run, record it explicitly; do not pass mocked/replay results off as real.

Impact-area check: project sidebar/editor/composer/navigation, ProjectService/Repository, remote entry directories, Source attachment, scheduled and phone creation. Codegraph twice reported no such table: unresolved_refs; source/contract review was used instead, and graph scan completion is not claimed.

## Verification of the project-rules integration phase (2026-10-10)

- architecture:check --changed: 0 violations; typecheck passed; lint passed (107 warnings, 0 errors). The code graph was unavailable; graph scan completion is not claimed.
- Affected selectors use remote-policy, projectOrder, useProjectSidebarPreferences as entries: 549 Vitest files, 6393 passed, 1 skipped, with the Node audit passing. The full merge includes upstream-added CLI/scripts; a default full-diff affected would report unmapped paths, so the selection scope is listed explicitly here.
- services/UI/sqlite-migrations module batch: 1489 of 1490 files passed; the newly-added prepareSession delete-race case failed at first during the run; the post-fix targeted 21 files, 109 cases, plus the navigation/identity/prepare regressions added last, all pass. That intermediate batch is not recorded as all-green.
- CLI migration targeted run: 7 files, 64 cases pass. AST comparison confirms both original branches' existing CLI migration IDs/SQL all preserved; the app's dual 0004 and the Source identity/schema ledger/checksum/rollback are verified by the migration cases.
- Rebuilt macOS Electron: VPR01 tiling, cross-device offline drag, refresh persistence and entry cleanup pass, run desktop-e2e-20261010-034929-123.
- Real local ServerCore HTTP/WebSocket + remote Host/CLI: project creation, immutable directory, rename, remove/re-add, file tree, first send, history reopen, CLI cold resume, archive and body preservation pass, run desktop-e2e-20261010-035958-302. Model responses used replay; this is not SSH evidence. The fixture server uses an isolated SPARK_DESKTOP_HOME_DIR, replacing skills inside the pinned root to verify cold resume, without modifying remote roots anymore.
- Fixture check passed; new cases stay manual-review/pending, not promoted to CI. The replay command needs E2E_PROVIDER_THOUGHT_LEVEL=disabled, consistent with the env preset's actual Option Spec; the local old high config is correctly rejected by upstream Provider Provisioning.
- TypeScript build mode writes desktop/out; the desktop must be rebuilt after typecheck before running E2E, to avoid treating the overwritten unpacked Host as the release artifact.
- Not executed: real SSH/WSL/Docker, real phone shared-host, Windows/Linux GUI, full theme/390px/i18n matrix. The pending visual cases of the old remote-details/device wrapper layer need review under this ruling, and are not evidence of having passed this round.

Untracked content in the original directory stays as-is; delivery uses an isolated-worktree dual-parent merge commit, fast-forwarding only when the original branch has not advanced. With later authorization, after the necessary checks pass, commit and push normally, without `--no-verify`, without creating an MR.

### Full test fixture convergence

Store creation is already an async migration boundary. Old tests must wait for `createSqliteSessionStore` to complete before reading, assembling or closing the database; fixture types use `Awaited<ReturnType<...>>`; a Promise must not be force-cast to the storage port to hide errors. Production persistence is still executed by the original runtime owner. Isolated-workspace dependencies must be installed per the repo's declared hoisted layout, to avoid stale install artifacts causing duplicate React and unapplied patches.

Persistence tests isolate operator config, preventing local plugins/MCP from mixing into the lifecycle; restore assertions include the agent-list reminder visible to the model but invisible in the body. PDF request tests use the current Provider Registry and the full Selection, continuing to verify real HTTP requests, capability switching and page order after cold resume.

### Commit gate fix boundary

Designated upstream as-is source is admitted per the architecture governance doc; this branch's additions, conflict edits and later edits continue module registration. Source line limit defaults to 800; the already-existing oversized CLI files and the moved-in module's remote connection hook keep their warnings this round; classes or migration directories are not mechanically split just to zero the warnings. Database historical migration IDs, SQL and checksums are unchanged. Test fixtures update to the current protocol and async initialization boundaries; deleted old config assertions are replaced by the actual config owner's coverage, without restoring retired interfaces.

A workflow sub-session's Shell selection inherits the parent runtime's already-initialized session snapshot; config unresolved at app creation time must not be reused. Scripts, experts and dynamic workflows share this inheritance rule, and model prompts and persistence must agree.

Close completion boundary: `process exit → stderr drained → lifecycle exit event → Host process ownership released → disposeAllAndWait complete`. Protocol close only makes the client unusable; it must not announce process and diagnostic wrap-up complete early; when spawn fails with no PID, the same completion signal must still end. TaskIndex tests pin each fixture's database path, preventing late initialization from following a global directory switch and locking other cases' databases.

### Final pre-commit re-verification (2026-10-10)

- Typecheck, CLI typecheck, lint, architecture and schema checks pass. Default 800 lines; registered large files keep warnings, architecture violations 0. During the fixes, mechanical splits done only for the line check were withdrawn.
- Full CLI: 36 tasks pass; root-tool Node tests: 35 files, 208 items pass. Admission-check fixtures backfilled to the current `caseName/spec`, continuing to reject public requests lacking identity or authorization.
- Deterministic regressions for process close and database fixture isolation first reproduced the failures; after fixes, the related 151 items pass; full root project: 2199 of 2201 files pass, 2 skipped; 20574 items pass, 13 skipped.
- macOS Electron sidebar VPR01 passes, run `desktop-e2e-20261010-130224-105`; source/artifact evidence is `fresh-stable`.
- Local real ServerCore HTTP/WebSocket and Host/CLI VP08/VP17/VP18 URL cases pass, run `desktop-e2e-20261010-130359-895`. Reused the same rebuild artifacts; 5262 output fingerprints exactly match the previous run; that run itself is marked reused-build and cannot alone claim a rebuild. Model responses still replay.
- Real SSH/WSL/Docker, real phone shared-host, Windows/Linux GUI and the full theme/narrow-screen/i18n matrix still unexecuted; pending cases not promoted.

### staging test contract sync

Generic auth header and config identity cases pass through the existing `ModelRequestSecurityState` injection passthrough port, focusing on verifying credential substitution and isolation in actual SDK/HTTP requests; the official-version request security check is still verified by an independent end-to-end security case. Old fixtures must not rely on the accidental behavior where an incomplete PAT once bypassed validation. The tool's Provider compatibility constraint only applies to the inputSchema the model actually receives; outputSchema is for local output validation, keeps the strict result union, and adapter tests prove it does not enter Provider tool declarations. The runtime line-count case syncs the ruled 800-line cap.

The Provider Provisioning regression follows upstream's current contract: an invalid default is only a preference, kept as-is after a full sync succeeds, with the Host resolving the recommendation; a default pointing to a deleted item or an invalid model does not trigger rollback. Real IO, refresh or commit failures still roll back and reject the first connection. Sync-updated the R3A-PRV-05/11 active case matrix; historical archives keep their original records.

### staging merge re-verification (2026-10-10)

- This round merged `da486efbbb`; type, CLI type, root/CLI/CUA lint, architecture (0 violations), schema and tool Node tests pass. Architecture regression 37 items, tool Node regression 210 items pass.
- Cold resume keeps both project additional directories and history snapshot; continuous/replayable regression 9 items pass; remote onboarding service assembly 13 items pass. CLI old assertions and auth fixtures fixed, targeted run 93 items pass; Provider formal disk/Registry 13 items pass.
- The history fixture used to start app-server with empty stdin; the protocol exited before the async migration completed, so the history DB was never built. Changed to wait for the existing `storage-migrate` command, then write the isolated history data; the Host starts only after all call chains complete.
- macOS Electron: HF01/HF02 history-first display, send-blocking before initialization and explicit retry pass (`desktop-e2e-20261010-141711-970`); VPR01 tiling/ordering/entry removal pass (`desktop-e2e-20261010-142323-510`); local real ServerCore/Host/CLI VP08/VP17/VP18 URL creation, first send, history and cold resume pass (`desktop-e2e-20261010-142630-127`).
- All three successful E2E runs were reused-build; 5274 output-file fingerprints exactly match this round's fresh-stable build run `desktop-e2e-20261010-141320-708`. Models used replay; real SSH, real phone, cross-system and the full visual matrix are still pending; pending cases not promoted.

Root project first full run: 2512 files, 23809 items pass, 5 files/48 items skipped; plus 3 CUA connection timeouts and 2 old Provider assertion failures. A low-load merge re-verification of those two files' 28 items all passed; the first full run is not recorded as all-green. The CLI parallel batch hit subprocess timeouts under high machine load; later re-verified with single-task/single-worker at the original thresholds.

The newly merged `v4-cold-resume` history-first case missed awaiting the async `bootRestartedServer` and failed before reading `store.getSession`; after backfilling the await, the same file's 50 items pass, without changing the cold-resume assertions or production execution logic.

The OAuth caller timeout regression must explicitly control the authorization URL publish timing: after the caller budget ends, it may first return a connecting snapshot with no URL yet, while the background authorization transaction continues publishing the URL and completing the reconnect. The case uses a gate to guarantee the timeout precedes the publish, and asserts the URL only after waiting for the publish-complete signal; it must not rely on the async credential write finishing within 20ms, and the production timeout is not extended.

Startup-layer regressions sync the current contract: the attachment cold-resume hook's fifth parameter is the optional persistent message snapshot, the directory still occupies the fourth; the title request follows upstream's host-session classification (interactive is main), expressing purpose via query-source=session_title, not reverting to the old other classification. Tests assert both headers. Request-port tests move large module loading to the file-preparation phase; real App migration and parent-child workflow integration cases use a 30-second framework budget, keeping all result assertions, product timeouts and cancel rules, so the default 5 seconds does not misreport real initialization overhead as a behavior failure.

CLI merge full batch completed 35/36 tasks; the remaining 6 bootstrap failures, after the contract and framework-budget fixes above, all passed: 54 items across the 5 originally-failing files. The formal push still runs the complete pre-push gate plus the user-authorized root project and CLI full tests, without skip-check parameters.

The Debug API's file tests must explicitly pass fixture logDir, eventPath and dbPath, and clean up the fixtures when done. An old case omitted logDir, causing the real API to scan operator logs; under full concurrency it hit the 5-second timeout. New source-path assertions pin the isolation boundary, keeping the original timeout and the real Hono request/response verification.

2026-10-11 re-verification: two root full runs both 2514 files, 23814 items pass, 5 files/48 items skipped. In the full CLI batch, 35/36 tasks pass; two real-initialization tests on an external temporary disk hit 5-second timeouts; re-running the same two files on the local temporary disk at the original thresholds, 51 items all pass. The Debug isolation fix first reproduced source pointing at user logs; after the fix, 6 files, 19 items, plus typecheck and lint all pass. Aborts from insufficient disk and external-disk timeouts are recorded separately, not as product assertion failures or full-run all-green evidence; the formal push still runs the complete gate.

The real remote HTTP/RPC unit test's server must explicitly bind the loopback address the client uses, and wait for listening before reading the port. When the default IPv6 listener mismatches a pinned IPv4 client, the random port can hit another IPv4 service on the machine, and the handshake receives HTML instead of fixture JSON. The regression asserts the listening address, keeps real HTTP/WebSocket and ENOENT/ELOOP behavior, and does not dodge via a mocked network.

The workflow B18 close regression uses the runner's `model_request_started` to verify no new request starts after close, and run events to verify no more progress is published; server arrival time does not equal request start time. Real loopback logs reproduced a request started before close and already canceled arriving after close returned, so the existing cancel-echo invariant runs after the observation window ends, and in-flight packets are not misjudged as new retries. The close-time persistence, stop reason and same-journal restore assertions stay.

Targeted re-verification of this round's two fixture fixes: HTTP/RPC 12 items, workflow lifecycle/stop/service 253 items pass; root and CLI types, root/CLI lint, architecture (0 violations) pass. The original request-cancel, restore and directory-invalidation assertions stay; the complete pre-push result is subject to the actual push output.

The phone relay's real WebSocket fixture likewise pins the IPv4 loopback listener, and asserts the listening address before returning the connection URL. The original KICKED case hit a wait timeout in the full run and passed in 49ms when re-run alone; the fixture was confirmed to also have an address-family mismatch, fixing this independently reproducible isolation gap; a single pass is not claimed to have reproduced the timeout scene. Real handshake, reconnect after KICKED and the original 5-second wait cap stay.

The Relay address regression failed first (listening address was `::`); after pinning the address, the same file's 22 items plus root type/lint/architecture checks pass. That round's full root result was 2513 files/23813 items pass, 1 relay timeout; the CLI under high concurrency hit migration timeouts, App initialization timeouts and an OAuth URL count assertion failure; under low concurrency with the original assertions, the targeted 5 items all pass. The formal gate later uses a single worker, with check scope and failure propagation unchanged.

2026-10-11 test-scope ruling: cancel the large-scale unit-test reduction, removing only the App case with a history timeout record. Deleted the desktop relay's `recovers desktop device transport from relay KICKED without entering a terminal state`; it had exceeded the 5-second wait budget in the full gate. This deletion reduces direct regression coverage of automatic reconnect after desktop KICKED, and does not mean the scenario has been verified by other tests. The same file's other transport cases, the phone KICKED conflict case, all CLI/standalone CUA unit tests and E2E stay; the product reconnect logic and test timeouts are unchanged, and no skip or Git-check bypass is used.

2026-10-15 per user confirmation, removed the phone relay's `keeps KICKED relay errors scoped to mobile session conflicts`. The case exceeded the 6-second wait budget in the push gate; the single-file re-run passed, but it made the whole check batch need a re-run. This deletion reduces direct regression coverage of entering the session-conflict terminal state after a phone KICKED reconnect; the shared retry strategy's unit tests stay, and product behavior is unchanged.
