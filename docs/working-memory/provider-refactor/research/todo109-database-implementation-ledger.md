# Todo109 Database Implementation Ledger

> Implementation baseline: `dfce309227`; old-format baseline `staging_backup@790884b1ce`. 2026-09-10: implementation, storage regression and key Pro desktop acceptance done; remote/phone joint real-device limits are in Section D, and passing on all platforms is not claimed.

## A. Agent Storage Contract and Per-Table Conclusions

The existing 0001-0019 SQL is kept as is; `0020_provider_model_selection` is added, using a fixed SQL data transformation (no new runtime account dependency and no change to historical checksums). The migration first pins the current selection of old sessions, then fills in the new members of historical messages/Parts, so that message transformation does not change how the current selection source is judged.

| Table | Comparison conclusion / action this round | Verification status |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| session_entry | runtime/model_selection adds modelSelection; all old data members and metadata are kept. Other entry types stay as is | Original database assertions, restore, Pro passed |
| message | user.model → modelSelection; assistant providerID/modelID/variant → providerId/modelId/reasoningLevel; historical source does not change identity; old members kept | Original database, frozen old Reader, update/fork passed |
| part | timeline separately stores fromModelSelection/toModelSelection; subtask separately stores modelSelection; old objects not overwritten | Original database, frozen old Reader, update/fork passed |
| session_input | modelSelection/mode not recorded in the old payload stay missing; no old field to convert | Whole-table protection, protocol restore passed |
| model_usage | TS name adjusted, SQL provider_id/model_id/variant unchanged; historical source and statistics unchanged | Original whole-row protection passed |
| turn_usage, tool_usage | Turn/tool usage and associations are not changed by the Provider refactor | Original whole-row and foreign-key protection passed |
| local_setting | The deprecated global reasoningLevel old row is kept and not migrated into an explicit Session selection | Original whole-row protection passed |
| session, todo, permission, input_history | Persistence contract unchanged; no change to content, ID, relations, time or order | Original whole-row and foreign-key protection passed |
| session_target | Target storage format does not change due to the Provider refactor, run state unchanged | Original whole-row protection passed |
| workflow_definition/run/activity/event, session_task_link | JSON such as opts/result stored as is; link.model is an existing execution record and is not bulk renamed | Original whole-row/foreign-key protection passed; producer/consumer review done |
| dwf_run/actor/node/event | Keeps the 0019 standalone journal, resolved_model and bindings, without implementing the engine early | Original whole-row and foreign-key protection passed |
| schema_migration | Appends 0020; 0019 and earlier SQL/ledger/checksum unchanged | Whole-table, repeated-open and fault tests passed |

### New Reader / Writer Contract

```text
Database open -> migration 0020 -> current Reader -> normal history/run interfaces
Old fields  -> only migration and rollback Reader
New config missing -> normal content readable, config needed for execution checked by the existing entry
```

- The SQLite adapter unpacks new Part members into the existing logical Port's fromModel/toModel/model; the run layer does not touch old fields. Readability must tolerate a missing toModel, and no empty-string Provider is forged.
- New User/Assistant only consume new members; old config fields are not used as a read fallback. When saving an old row the original old members are kept and the old snapshot is not continuously updated; whether new records need minimal old fields is decided by the frozen Reader tests.
- Delete the per-session migrateLegacyModelSelection on SessionStorePort and its call during bootstrap restore. Migration is gated by database version, not by every restore.
- Migration SQL targets records with a clear old source; unknown builtin identities are not bound and keep their original source. Ordinary historical model sources need no Registry/Account query.
- Updating the database does not touch task activity time, and does not change the mode/order/execution binding of accepted inputs. For a legal historical representation of an existing modelSelection on an old message, the source must first be distinguished in implementation; an already published field must not be mistaken for an unreleased intermediate state.

## B. App Databases

TaskIndexRepo/AutomationRepo/OffPeakTaskRepo share tasks-index.sqlite. Table creation/column addition has been unified into a database-level versioned migration, keeping the existing necessary initialization behavior.

Implementation boundary: the unified entry is owned by the task database module of services/session, and all three Repos call it before opening for read/write; Agent's concrete adapter is not reused across domains. Table creation, column addition and indexes go into 0001 (taking over existing/partial tables), and the Provider data transformation goes into 0002. The database-level ledger is checked inside an IMMEDIATE transaction, and failure rolls back. Declarative SQL/column lists take part in the checksum; TS data transformations use a frozen semantic version identifier, and function.toString() must not be used as the checksum (bundling rewrites function text); published transformation implementations must not be edited in place.

Automation's old default selection is explicitly written as JSON null at migration; an old selection that exists but cannot be determined stays SQL NULL, and execution requires reselection. Normal dispatch no longer checks the old model column. Off-Peak old data has no Provider identity and cannot be filled in with the current account in a database transaction or list/get; the Ticket/old columns are kept, display shows config pending repair, and the currently effective new selection only derives availability.

The old ACP ID cleanup is a migration that existed before this round, and its historical product ruling is not changed on the side; Off-Peak marking/grouping and deleted-reference cleanup are maintained by the index Repo as repeatable association projection maintenance, not as Provider data transformation. The retention reason is recorded at implementation.

The minimal compatible write is located: the old model-switch Reader unconditionally accesses toModel.providerID, so a new timeline keeps one old toModel object; updates do not overwrite the old snapshot. The old User hydration has null protection, but the protocol mapper's modelRefFromInternal unconditionally reads user.model, so a new User also keeps a minimal old model object. The Assistant old protocol mapper constructs the source object and stays readable even with missing fields, so there is no blanket dual write.

Copy boundary: the logical Reader carries no old model fields, so fork cannot regenerate the old snapshot from it. Storage writes accept optional original record coordinates (sessionID/id), and the adapter keeps the original record's old fields when copying; Core only passes original/target IDs and does not parse old config. The atomic fork bundle also carries the message/Part coordinate mapping and runs inside the existing transaction; no separate migration service or read fallback is created.

Conclusions on the eight App tables: the old model/provider/thought_level of `automations` generate model_selection; `automation_runs` had no reliable complete identity in the old version, and historical execution selections are not guessed; `off_peak_tasks` keeps all old model fields and the Ticket, and a missing identity is not bound; `tasks` and the four group/order/workspace association tables keep original records. Full fixtures of all eight tables and the old Reader are both verified, and the only new ledger is `tasks_schema_migration`.

Old logic retained that is not part of this round: TaskIndex's ACP task ID cleanup predates the Provider refactor; Off-Peak marking/grouping is association projection maintenance; OffPeak's awaiting_approval → running is an old lifecycle repair, not a model selection transformation. TaskIndex's `model` is a list display fact and must not be mistaken for an old Selection and deleted as a read bypass. This round does not re-rule these existing semantics.

## C. Call Chain, Completeness Review and Scope

- Agent owner: after opening, `sqlite-session-store.ts` applies 0020 through the existing `migration-runner.ts`, then lets the Repo read/write; App owner: the initialization of the three Repos uniformly calls `tasksDatabase/migrations.ts`. The two physical databases keep separate accounts and separate transactions, and do not import each other's concrete adapter.
- Transformation source: compared item by item against the old baseline repo format, the implementation baseline's `model-selection-migration.ts`, `automationSelectionMigration.ts` and the shared old identity resolution rules; the two replaced files above and the SessionStorePort per-session migration API are deleted. Frozen SQL/TS transformations do not reference mutable Provider/Account rules at runtime.
- Normal entry: Agent codecs only consume new members; bootstrap's create-app, message-mapper and transcript-hydration no longer restore the old selection. App Automation distinguishes JSON null from SQL NULL by default, with no old-column fallback; OffPeak `projectModelSelectionIssues` only projects errors and does not write the database to migrate in list/get.
- Producer: Core message persistence still goes through the Port; the SQLite adapter defines the physical compatible fields. The atomic bundle of `session-fork.ts` and the copy in `workspace-checkpoints.ts` both pass original record coordinates, and the adapter carries the old snapshot inside the existing transaction. A child Session's current selection is the new selection at the fork boundary and does not copy the parent Session's current config; the original parent entry is unchanged. Shared session explicit import keeps its independent import boundary, with no ordinary read fallback restored.
- Workflow: `repositories/script-workflow-runs.ts`, `script-workflow-activities.ts` and `session-inputs.ts` have no change against the old baseline; the model in the Core workflow scheduler/expert is an event/execution result fact, not a persisted Selection to be reinterpreted by the current account. Original JSON, statistics, order and child-session associations are kept.
- A whole-repo search of database drivers, table creation and path entries shows that the Provider refactor involves the two databases above as its own SQLite owners. The desktop Chrome Cookie reads a browser database, and stability telemetry / remote connect only diagnose SQLite errors; neither is a third owner. JSON/Markdown config, external caches and third-party libraries are not part of this round's DB migration.
- Two-way review: old fields and values are protected by original SQL assertions; current protocol/execution no longer restores from old fields; missing config only blocks execution that needs a model and does not hide content; Provider mapping has no account query and no entitlement judgment; historical provenance is not mapped; no change to owner/workspace identity, continuous/replayable or Ticket policy.

## D. Verification Evidence and Limits (2026-09-10)

### Automated and Static Checks

- The whole Agent batch of 10 files **195/195 passed**, covering provider-database-migration (9), session-model-selection-migration (16), session-store (44), the new physical codec, App/Protocol unbound resume, shared context import and fork and related chains. `provider-migration-unrelated-tables.ts` provides legal association fixtures for 22 business tables; it checks whole rows, foreign keys, old ledger, time and content, not just that the tables exist.
- The App final merged batch of **9 files 137/137 passed** (same coverage as the previous round's 123+14, not cumulatively counted again), including workspace identity, Off-Peak marking and Selection View. Core adds `tasksDatabaseMigration.test.ts` with 9 cases and `tasksDatabaseRollback.test.ts` with 1 case, including eight-table protection, three-Repo initialization, fault rollback, partial-column takeover, checksum, two threads opening at the same time converting only once, offline, Ticket retention and downgrade then re-upgrade.
- The frozen Readers are in `tests/fixtures/staging-backup-*-readers.mjs` on both sides, derived from real functions of the fixed `790884b1ce`, and do not reference the current Reader. They prove that data added/modified by the new version can be handled by the old content read chain; this is not a claim that the full old Electron was started.
- Root `pnpm typecheck`, `pnpm lint` (existing 42 warnings / 0 errors), `pnpm architecture:check --changed` (0 violations), Agent contracts/adapters/core/bootstrap type checks and related builds passed. The new tests use esbuild directly, so the services dev dependency and lockfile were added; the frozen/offline lockfile check passed.
- The Agent's own stricter lint still reports 8 existing overlong files and 3 existing warnings; they are not eliminated by deleting historical migrations or splitting unrelated large files. Root lint does not cover the Agent, so a root pass must not be written as the Agent being all green.
- Whole-repo `pnpm knip` still has many existing unused/unlisted hints and is not claimed to pass. The esbuild undeclared dependency found this round was fixed; a source call search for the deleted APIs/files leaves no residue. dep:refs is unavailable for Agent path resolution, so targeted source reference checks were used, and the graph tool is not claimed to pass.
- In the wider regression, `runtime-unbound-resume.test.ts` has one existing error-message assertion failure: it expects `Select a model before continuing` but actually gets wrapped as `Model creation failed`. Rerunning with the fixed `dfce309227` Core source fails the same way; execution still rejects the missing config before model creation, and does not secretly pick a model. This round does not widen the fix to this old issue.

### Pro Centralized Desktop Verification

- Pro isolated directory `/Users/dev/Desktop/projects/Z.AI/forge-db109-e2e.L1ztpm`; its original workspace and real user databases were not overwritten. One whole-batch build, reusing the pending `conversation-session-unbound-resume.test.ts`.
- Run ID: `desktop-e2e-20260910130906791-p75075-7e14793053e6f24c`. The report is in `packages/desktop/.e2e-artifacts/<Run ID>/summary.md` under the directory above. **1 spec / 1 test PASS, zero flaky, zero infrastructure failures**; one case chains four cold-start scenarios.
- Verification: the first real start first migrates the old selection with original fields kept; a missing level / invalid Provider does not prevent showing history; when a rollback write leaves new fields missing, 0020 is not re-run and the model selection stays empty; after the user reselects, the same Session submits successfully and gets a replay reply. No real model service was called, and pending is not auto-promoted.
- The key database/Reader/protocol assertions of DB109-01～13 are covered; DB109-14 is **partially verified**: desktop local real-device, both protocol clientModes and workspace identity unit tests passed, but the phone shared-host + real SSH/WSL joint E2E was not run, and protocol unit tests are not equated with joint real-device runs. Windows / the full old desktop binary were likewise not run for real.
- Agent 0020 only converts JSON and adds no business tables/columns; App adds a database-level ledger. The user was asked to coordinate with the CLI owner, with no confirmation yet; no external message was sent on my own, and syncing cannot be claimed. Team confirmation is still needed before release.

## E. Review Gap Repairs (2026-09-10)

Top principle reconfirmed: **on rollback, or rollback then upgrade, a model selection may become invalid and be reselected by the user; but a change in this round's selection format must not make a session/task unopenable, lose body text, or report an exception when reading for display.** The necessary config validation before execution is kept and no model is secretly chosen for the user; this is not swallowing real exceptions such as database corruption or IO failure.

### Two Fixes and Boundaries

1. For an old User `model` whose identity cannot be determined, `0020` produces `modelSelection: null`; the original Reader passed it straight through, so protocol `info.model` validation failed. The new regression first reproduces the ZodError, then the SQLite Reader parses with the public Selection structure and projects an invalid new config as missing. Timeline/Subtask previously only checked for object, so the same kind of defective identity would also leak through the protocol; they are now validated too; legal historical identity, level and Timeline label are kept, with no Registry/account lookup. **No change to the SQL/checksum of the committed migration, no re-run, no deleting or patching old on-disk values, no restoring the old field fallback.**
2. The restore plugin writes SQL directly, bypassing the ordinary Writer's minimal old User object; the frozen old Reader throws because `model` is missing entirely. The import script only adds `model: {}`, so the old version's model may be invalid but content is readable; the current version still uses only `modelSelection`, with no wider Assistant dual write and no re-ruling of ACP source identity.

```text
Old database first upgrade -> existing 0020 -> SQLite Reader structure validation -> content/protocol read normally
Old-format write during rollback -> upgrade again (ledger not re-run) -> missing/invalid new selection does not block content
Explicit restore import -> new selection + minimal old object -> new/old Readers can both read body text
```

### New Proof and Re-verification

- `database-rollback-readability.test.ts` directly runs real migrations, SessionStore, the protocol mapper/schema, and calls the frozen `790884b1ce` Reader; it covers empty old object, half-defective identity, null, missing new fields, wrong-type level, and original fields/body/ledger being kept. The real restore CLI child process uses two temporary SQLite databases and a snapshot file, and after importing User/Assistant reads the body in the old Reader and in the current protocol after re-upgrade, with empty stderr. No user database was accessed.
- The Agent merged batch of **6 files 96/96 passed**, and the App two-database migration/rollback related **2 files 10/10 passed**. Tests went red then green; the missing-field comparison is readable, and a legal but unknown Provider selection is still kept, not erased from history just because it cannot be executed.
- Root `pnpm typecheck`, `pnpm lint` (42 existing warnings / 0 errors), adapters build, bootstrap type check, desktop `typecheck:e2e`, fixture check and architecture check passed. Single-file lint of the modified codec: 1 file / 96 rules / 0 diagnostics. The Agent whole-repo lint ran after fixing the invoking PATH and still fails on unmodified overlong files such as CLI/contracts, so the Agent whole-repo lint is not claimed to be all green.
- Pro re-verification run: `desktop-e2e-20260910150113615-p79512-7b913cccfacc70a8`, same isolated directory, **1 spec / 1 test PASS**, four cold-start scenarios. The newly added old User `model: {}` still shows the question and reply after migration, with no config-format exception on read; after rollback removes the new User fields and it starts again, the old ledger is unchanged, the body is visible, and after reselection the same Session continues successfully.
- The earlier attempt `desktop-e2e-20260910145741668-p78675-f3dd3d3bd47d9881` failed at sending the first preparation message and had not entered the migration fixture; the failure record is kept, not counted as a pass, and no root cause is asserted directly. After adding "expand details" diagnostics, the rerun above passed **with no further product code change**. First-run stability is not claimed to be proven here, and the independent send problem is not widened into a fix.
- The full old Electron binary, phone shared-host/real SSH joint and Windows GUI were still not run; old-version evidence comes from the frozen actual Reader, and Pro evidence is the current version cold-start desktop. The existing external coordination limit is unchanged. This repair does not change table structure/migration ledger, adds no coordination item and does not auto-push.
