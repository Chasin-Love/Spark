# Todo 146: silent startup when no migrations are pending

Date: 2026-09-15; follows Todo 145 and the user-confirmed startup display. Status: implementation and code review complete; Electron GUI / target-platform acceptance pending.

## Goals and display contract

- Normal restart with no pending migrations: the original Logo → main UI, with no title, description, timer, or text button throughout; no artificial delay.
- After a migration need is confirmed: upgrading local data → saving updates → finishing startup → main UI. An empty database uses initialization copy, never claiming to upgrade historical records.
- Waiting text shows only when waiting for the lock after a migration need is confirmed; lock waits without a confirmed or any migration need keep the Logo. Errors always show, with manual retry where applicable; migrations never auto-rerun.
- During cross-database preparation, keep the overall initialization/upgrade notice; show saving only in the real commit phase of the last database the Host marks, and finishing startup at last-database ready / service assembly. Intermediate databases' commits and maintenance do not announce wrap-up early.
- Once triggered by this round's migration need, the display stays until this startup ends; cross-database, maintenance, and service assembly never regress to upgrading. A refresh restores from the same-generation Host snapshot, and a new attempt resets the facts.

```text
The SQLite executor checks the ledger → the Host aggregates this round's migration facts → the Renderer derives silent/migration/error
                                ↓
                          same-source ARMS facts
No pending items → silent maintenance/service assembly → same-generation ready + port → main UI
Pending items → show notice / re-check after taking the lock → original SQL/COMMIT → maintenance/service assembly → main UI
```

## Implementation boundary

- Keep the existing global phases; maintenance becomes its own maintaining phase. New structured migration facts: kind (none/initialize/upgrade), actually executed count, committed count; when the fields are unknown, do not infer no migration is needed.
- The migration executor reads the ledger for a display precheck before taking the lock; on BUSY it stays unknown and waits along the existing lock-wait path. After taking the lock it reads the real ledger again before executing. The precheck does not authorize execution and does not change frozen SQL, checksums, migration IDs, or per-database transaction boundaries.
- The Host aggregates by internal database ID: the need kind holds within one attempt, executed/committed counts sum over each database's latest snapshot without accumulating across repeated stage notifications; service assembly, failure, and refresh keep the facts. A retry clears the previous facts.
- The CLI's new facts are optional protocol fields, and old notifications still parse; no new storage-specific control commands go to old remotes. Mobile stays shared-host; desktop-continuous and web-remote-replayable are unchanged.
- Within the same Host attempt, successful preparations are reused by CLI-reported, normalized real database paths; only Workers that closed and exited successfully may register. Failure, retry, and a new Host never reuse the old completion set. A repeated path, after the dedicated handshake replies reuse, is not opened/migrated again but still needs an exit confirmation; no promise of fully eliminating CLI bundle startup overhead.
- Normal startup mounts no timer/body text, and RootStartupLoading reuses the Logo and theme; Chinese and English stay in sync. Error pages keep their recovery ability.
- ARMS keeps the total preparation duration and the established disk statistics scope, adding the migration kind and actual executed/committed counts, distinguishing no-migration from another-process-completed. No periodic network requests or disk scans are added.
- Database checks are not skipped through a permanent migrated flag, existing maintenance is not removed, and the SQLite lock policy is unchanged; no claim that no migrations means zero IO or a guaranteed millisecond startup.

## Execution checklist

- [x] Update the spec, catalog, and coverage matrix.
- [x] Tests first: no-migration restart, initialization, upgrade, lock contention, rolled-back commit facts, Host aggregation/refresh/retry, same-database reuse, no-text and error display, ARMS.
- [x] Executor and strict protocol new facts; maintenance state independent.
- [x] Host aggregation and this-round successful-path reuse.
- [x] Silent UI, fact-driven migration display, both languages, and telemetry.
- [x] Typecheck, lint, architecture gate, frozen-migration regression, build, isolated run probes, post-development review.
- [ ] Electron GUI / target-platform acceptance: E2E updated and executed, but the environment failed before session creation, so it cannot count as passed.
- [x] Record results and commit; the GUI environment failure is honestly recorded, pending not promoted, no pass claimed.

## Acceptance cases

| ID | Scenario | Assertions |
| --- | --- | --- |
| SILENTDB-01 | migrations done, restart while holding the write lock | Logo visible, no body/buttons at all, Root does not mount early; enters after release |
| SILENTDB-02 | empty/old database | initialization/upgrade distinguished; shown only after the need is confirmed; ready comes after COMMIT/close |
| SILENTDB-03 | the other side holds the lock and finishes the remaining migrations | this connection does not rerun; the need existed, executed/committed are 0 |
| SILENTDB-04 | SQL fails midway | error shown; actually-executed count may be non-zero, committed is 0; manual retry is a new attempt |
| SILENTDB-05 | multiple databases mixed, and reload | even one database needing upgrade shows it; maintenance/the next database does not regress the notice; same-generation snapshot recovery |
| SILENTDB-06 | same actual session database, different cwd | only the first success executes preparation; relative paths pointing at different databases do not merge; failure does not reuse |
| SILENTDB-07 | ARMS | kind/executed/committed share the Host's source; original total duration and disk statistics kept |
| SILENTDB-08 | Chinese/English and themes | normal startup shows no visible text; error and migration copy are visible and correspond to real facts |

E2E keeps using the conversation-session-database-startup pending spec; no real user DB, no 20 GB performance test.

## Implementation and verification record

- The final app-side focused regression: 11 files, 144 items passed; then added duplicate lock-wait regressions around the precheck, tasks preparation 6 items passed. The earlier extended regression including relay, disk, and service waits: 12 files, 54 items passed; the Repo extended regression: 4 files, 110 items passed.
- CLI async migration and session-store regressions: 2 files, 52 items passed; frozen SQL and crash recovery: 2 files, 7 items passed. Only the precheck/notification changed; the task-database migration definitions and all session-database migration SQL keep their original text relative to HEAD, with checksum computation and in-lock ledger re-checks preserved.
- Root typecheck, lint (45 warnings / 0 errors), architecture (0 violations); desktop E2E typecheck; CLI adapters/bootstrap tsc builds pass. Desktop tsup, Vite, and CLI bundle builds pass.
- Real built-in Worker isolated probes: empty task database 3/3, empty session database 22/22; reopening gives none + 0/0 with the ledger unchanged; reuse only sends path/completion frames. No user database touched, no 20 GB performance test.
- React real-mount tests: no body text and no timer during the silent phase; the timer starts after a migration is confirmed; failure clears the timer and retry clears the display. Intermediate commits/maintenance across multiple databases do not show the global saving/wrap-up.
- Review fixes: a successful COMMIT publishes the committed fact immediately, so a later close failure does not drop the commit count to 0; each lock-acquisition stage before and after the precheck publishes its wait independently, so an unknown wait does not swallow the post-confirmation migration notice; when async realpath completes, check whether the Worker has already exited, avoiding a late write-back.
- E2E cases updated (silent lock wait, refresh, Host rebuild, no text in the DOM throughout after lock release), but execution failed before browser session creation: `session not created: Chrome instance exited`. Report: `packages/desktop/.e2e-artifacts/desktop-e2e-20260915073633586-p297237-e0c4161e03b58901/summary.json`. pending not promoted; Windows/macOS, mobile remote control, and ARMS backend ingestion not yet real-tested.
- Logs: local `/tmp/forge-silent-startup-*.log`. Silent is only a display contract; database checks and original maintenance still run; the cache is limited to the same successful preparation and offers no permanent cross-startup skip. No promise of lower total migration time/memory, and the disk sampling frequency is unchanged.
