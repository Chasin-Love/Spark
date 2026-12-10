# Session-Manage Branch Sync with Upstream

2026-09-14: the user approved merging directly on `feat/session-manage`
`feat/multi-device-remote-3-real-ssh-feature` (`243b87c2c0`), without creating a worktree.
The IDs and definitions of this branch's migrations move later; the upstream migrations must run first.

## Migration Contract

```text
CLI schema_migration:
  0001..0019 -> 0020_provider_model_selection -> 0021_official_glm_selection
    -> 0022_backfilled_session_reasoning -> 0023_session_soft_delete_outcome

Host:
  tasks_schema_migration: 0001_adopt_task_schema -> 0002_provider_selection
    -> 0003_official_glm_selection -> 0004_project_execution_scopes
  schema_migration: 0005_projects
```

Keep upstream's historical SQL, checksum inputs and journal shape. This branch's old IDs
`0020_session_soft_delete_outcome` and `0001_projects` are historical aliases of the new IDs:
after verifying the old checksum, reuse the completed result without re-running the conversion; old records are kept for old code to recognize.
A fresh database still runs the upstream steps first, then this branch's steps. Aliases are only for this development branch's ID shift,
and must not be used to ignore checksum changes. If any step fails, no business writer may be opened.

`touchedTables` declares the tables each migration may modify, used together by backups and per-table boundary tests;
a missing, empty or illegal declaration is rejected before SQL runs. Upstream CLI 0020 declares
`message/part/session_entry`, 0021 and 0022 declare `session_entry`, and 0023 declares `session`.
Host task migration also follows the shared runner's table-level backup and per-database-path serial admission,
keeping `tasks_schema_migration`'s existing checksum and columns, and not inserting project columns into the frozen historical schema.
Backup restore uses each journal and must not restore business data while keeping the "migration completed" record.

CLI continues to exclusively own session facts, body, soft delete and outcome, and Host continues to exclusively own project ownership and organization state.
The two Host journals are only compatible historical bookkeeping and produce no business-state double writes.
Host 0004 moves this branch's existing automation/off-peak project execution directory columns after the upstream task migration,
ensuring a standalone Repo works; it neither creates projects nor assigns ownership. 0005 is still run by the TaskIndexRepo with settings.

## Behaviors the Merge Must Preserve

- The project tree and the real roots config directory remain the current design; the old Group/workspace sidebar is not restored.
- Project entries are persisted by Host, tabs only handle navigation; settings do not revive removed entries in reverse.
- The remote handshake keeps this branch's member commit and cancel checks, and integrates upstream's RPC dispose,
  close validation during handshake, close settled by connection identity, publish-point unified reconnect and stable Source identity.
- The shared protocol registers both the project workspace prepare message and the resource snapshot message.
- Drafts save both projectId and initializeFromNewTask; user-scope config uses the base host.
- The storage-migrate dedicated entry does not depend on provider refresh or tool runtime preparation.

```text
handshake -> member/cancel/close validation -> sole Source owner publishes -> services generation swap
           | failure                    | reconnect
           v                            v
     reclaim unpublished connection       notify only once on valid publish

desktop-continuous -> same Host/CLI direct live stream
web-remote-replayable -> shared-host attachment -> snapshot/gap recovery
```

## Verification Scenarios

1. A CLI common old database, this branch's upgraded database, the upstream-upgraded database and a fresh database all complete in the new order;
   old IDs only convert bookkeeping, body/soft delete/outcome are kept, and repeated runs do not change data.
2. The Host upstream task schema precedes the project schema, and existing project IDs/ownership/order are not rebuilt;
   old and new journals coexist, the old checksum is unchanged, and automation and off-peak fields can be read and written.
3. With missing touchedTables, checksum mismatch or migration failure, business tables are not modified;
   table-level backup covers the actual written tables, and restore cleans the correct journal.
4. Keep and run both sides' existing handshake cancel, manual reconnect, multi-profile/same-path isolation,
   project entry removal and desktop/mobile interaction E2E; only migrate old locators, delete no scenarios.
5. Run the schema gate, architecture check, typecheck, lint and affected tests.
   Real database operations, pushes and MRs are outside this authorization.

Execution results and environment limits are in the record below.

WCP01 is verified with the current project design: create a local project with a root through the UI and delete it, asserting database soft delete;
on a full restart, even with an old settings snapshot for the same directory, the project must not be imported again or revived.
VP28 also checks both Host journals, confirming the upstream and execution-directory migrations complete before the project migration.

## Merge Verification Record

- Original branch HEAD: `00d7538a0e44d79c4dbe5ddc4e5c609233eb8057`; the merge target is pinned to `243b87c2c01ea4da6b5b6b6bdd71c4fab8e54528`.
- A protection branch was created before merging. 37 text conflicts were resolved directly on the current branch.
- The historical checksums of upstream's 22 CLI migrations and 3 Host migrations are all identical; this branch's renumbered CLI migrations have identical SQL/checksum, and the project migration keeps its frozen-checksum test.
- Final SQLite/Repo/draft targeted runs: 8 files, 193 items pass; project and ownership targeted runs: 21 files, 166 items pass. Includes old-ID upgrade not re-running, checksum rejection, transaction rollback, concurrent migration, and backup restore for both journals.
- Remote handshake, WebSocket, window Registry, Main attachment: 4 files, 147 items pass in total. The merge's newly added WSL simulation case fixed cross-describe window fixture contamination, waiting on the new attachment ACK.
- CLI storage/model migration/cold resume: 9 files, 163 items pass in total. A protocol case hit the default 5-second timeout when run in parallel with a build; after temporary timing located the subscribe/fork cost, the diagnostics were removed and the 12 items were run alone at the original timeout, all passing, without loosening product or test timeouts.
- UI restore, config routing, workspace identity and draft targeted runs pass; the new restore only persists lastActiveWorkspace and does not let old settings revive navigation.
- Desktop E2E (isolated HOME, mock replay): the VP28 and WCP01 specs both pass; verifying migration order, first-time ordering, project deletion and full restart. The report is at `packages/desktop/.e2e-artifacts/desktop-e2e-20260914-040830-608/summary.md`.
- The `storage-migrate` dedicated entry's 3 items pass, including standalone-process first upgrade, idempotent restart and checksum rejection.
- `pnpm typecheck`, CLI production-code typecheck, `pnpm lint`, `pnpm db:schema:check`, `pnpm architecture:check --changed` and `pnpm test:architecture` pass. New architecture violations are 0; lint is 0 errors, keeping the repo's existing warnings.

Checking this branch's diff against upstream shows no whitespace errors; the two end-of-file blank lines in the upstream-brought document-skills and the three trailing-space spots in the docs template are kept.

This round did not connect real SSH/WSL/Docker devices for end-to-end debugging, did not run the whole repo's tests or a full feature-boundary codegraph scan; the remote-control conclusions are limited to the simulated protocol regression above. No app upgrade was started on a real data directory, no user database was modified, and nothing was pushed or no MR created.
