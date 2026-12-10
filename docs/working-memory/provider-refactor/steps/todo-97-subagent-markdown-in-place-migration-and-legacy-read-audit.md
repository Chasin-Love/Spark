# Todo 97: Subagent Markdown in-place field migration and dedicated re-review of legacy field reads

> Verification ownership update (2026-09-09): the remaining under-tested items / manual promotions of this document are handed over to [Todo102](todo-102-verification-debt-closeout.md), which closes the independent verification schedule in this document; historical evidence is kept, and the handover does not mean the tests passed. The Wiki one-time migration boundary is implemented and accepted, and all development items of this Todo are wrapped up.

> Status: the ruled development scope is complete; on 2026-09-09 the Wiki one-time on-disk migration and the second review were added. Execution evidence is in the [overall record](../research/todo94-97-execution-and-review.md) and the [per-storage audit table](../research/todo97-selection-storage-audit.md). The "current facts / pending execution" in §4/§5 below is the kickoff record, and the latest results follow the audit table and §7/§8; verification debt is taken over by Todo102 uniformly.
> Overall goal: the user-readable Subagent Markdown keeps `model` and `thoughtLevel`, and only for files in the user data directory migrates the old Provider identity in place within the original fields, while project and plugin files are not modified automatically; in parallel, thoroughly review the intermediate format compatibility and the runtime read-back of old fields across the whole Provider / Model Selection migration chain.

## 1. Two principles that must be executed and must be re-reviewed

1. **Do not stay compatible with intermediate formats that never went live and were already replaced by a new ruling.** Migrate only the old configs that were actually published, and add no reverse migration, dual read, dual write or priority branch for the wrong migration products of this round. The Subagent Markdown intermediate `modelSelection` is not converted back to `model` / `thoughtLevel`, and does not keep its official read/save path. Intermediate files on the user's disk are not cleaned up without being asked.
2. **Old fields are used only for migration, and after migration the official use must not read old fields again.** It is forbidden to read old fields back to fill values when the new field is empty, corrupt, the model is not selectable, the account is not logged in, the Provider is missing, or SSH is disconnected. Old data kept for rollback does not mean the runtime may use it. A genuinely old file that newly arrives can re-enter the explicit migration entry, but in-memory compatibility applied to the same file on every load must not be called one completed migration.

Here "old field" is judged by contract, not by field name: **the Markdown `model` / `thoughtLevel` explicitly kept this time are the official fields after migration**, and reading them normally does not violate the second principle. What is retired is the old Provider expression in them, and fields in other storages that were replaced by new fields. The internal/protocol structured `ModelSelection` is still valid; internal types must not be deleted repo-wide just because Markdown no longer uses the same-named fields.

Both principles must produce a per-entry audit table, tests and second review evidence. Completion must not be declared by writing only comments, changing only one decoder, or just not finding a field name by search.

## 2. Subagent ruled plan

- The official format of user / project Markdown remains `model`, `thoughtLevel`; create, edit, save, Host read and Agent load must be consistent, and must not generate `modelSelection` after saving.
- **Automatic in-place migration is limited to the user data directory `<data>/agents/`**. The project `.spark/agents/`, files bundled with plugins and all other sources are not migrated automatically and not written back; this does not cancel the existing feature of a user actively editing and saving project config.
- Do the deterministic old identity conversion per [Todo 96](todo-96-selection-offline-migration-and-resolution-consolidation.md): the old BigModel / Z.ai Coding Plan migrates to the same-domain Individual; the current connection, login, entitlement, Registry, View or model capability is not queried. Individual is only the migration landing point, and does not mean the user historically used a personal plan, and does not switch the connection.
- The model ID and thinking level keep the original intent; level alias governance belongs to Todo 95 and is not rewritten along the way. An inherited selection stays inherited, and no model is guessed because of the identity migration.
- After correctly decoding the actual old strings, change only the Provider identity; cover the old `provider/model` and `custom:...` encodings, guarantee lossless round trip of the model ID, and do no global replacement on the body.
- The automatic in-place migration modifies only the relevant frontmatter values, and keeps the body, comments, unknown fields and unrelated formatting; the existing serializer that rebuilds the whole Markdown cannot be used directly for migration.
- The internal profile, service interface and App-Agent protocol continue to use the structured `ModelSelection`. The overrides of the built-in Explore / general-purpose in `agents-state.json` still use the current structured fields, and are not changed back to the old JSON dual map for the sake of Markdown readability.
- The integration that obtains a valid selection when an explicit Subagent runs is the responsibility of Todo 96; this item does not replace it by keeping runtime resolution of old IDs, and does not pass the settings page off as passing the background. The accepted corrupt selection inheritance policy is not widened into another round of error handling design through this item.

```text
用户数据目录里的真正旧 Markdown
        |
        v
明确迁移入口：离线转换旧 Provider 值
        |
        v
原文件 model / thoughtLevel（正式格式）
        |
        v
正式读取 -> 内部 ModelSelection -> 有效选择解析 / 执行
                         不再回读旧身份或中间格式补值
```

## 3. File write boundary: ruled, user directory only

Implementation wrap-up: the shared plain text conversion and the official field codec, with the Node-only user directory migration reused by Host/Agent initialization; ordinary readers do not convert the Provider. The migration keeps the original file mode and other bytes, reuses the file lock, and compares the original text before writing; symlinks and read-only files do not get permission changes or followed out of scope, and a failure does not convert in memory to pass as complete. An out-of-scope old identity is still accepted as an explicitly unbindable selection under the existing validation.

The user has stated clearly: change only the files in the user directory, and leave everything else untouched. There is no need to design an automatic migration plan for projects, plugins or read-only sources.

- Complete the user directory migration in the existing user config initialization / migration phase, then load officially; reuse the existing initialization boundary, without building another scheduler or extending the load timing for other sources.
- The automatic migration must not traverse project or plugin directories to write back, creates no shadow copies, modifies no permissions and does not disable plugins automatically. The shared read contract is still unified, but no permanent identity compatibility bypass is kept for out-of-scope old files; an unmigrated old identity is not guaranteed to be usable, follows the established validation, and is not silently rebound.
- When the original file fails to parse, the write fails or the user edits concurrently, the migration must not be declared complete and must not overwrite new content. Use the existing async IO and transaction/concurrency protection, and do not introduce timed waits to solve a synchronization problem.
- Loading an already migrated file again should not call the old identity conversion again; a newly added genuinely old file can still be migrated. It cannot be just one global "migrated" flag that misses files added later.

## 4. Current facts, impact boundary and code seeds

This item is the planning of feature-boundary-planner, and the main layers are persistence / validation / commit-effect. There is no codegraph tool; what follows is targeted reading and earlier in-memory reproduction, and no full-repo audit is claimed.

| Level / scenario | Entry and shared implementation | Original intent and commit landing point | Current facts / must check |
| --- | --- | --- | --- |
| must-inspect: user / project settings form | SubagentsSection → subagentsService → subagentMarkdown | Form draft; an explicit Save writes each Markdown | The current serializer writes `modelSelection`; must be unified to the official original fields, and saving must not reintroduce the intermediate form |
| must-inspect: Host read | `packages/services/src/subagents/subagentMarkdown.ts`, `subagentModelSelection.ts` | The file is authoritative; returns the internal selection | Currently dual read paths depending on whether modelSelection exists; the intermediate format branch needs to be deleted, and the boundary between migration and official read made clear |
| must-inspect: Agent cold start | bootstrap `subagents.ts`, `subagent-legacy-selection.ts`, `app/create-app.ts`; core `profile-model-selection.ts` | Markdown → internal profile | Currently each import of an old identity changes only memory and does not write Markdown; must trace to the second read after restart, and not test only a single result |
| must-inspect: built-in overrides | the state importer / prepareRuntimeState of subagentsService, bootstrap state reader | `agents-state.json` | The format does not roll back; thoroughly check that the old dual map is read only at the migration entry, and the official reader reads only the current fields |
| invariant-only: out-of-scope files such as project / plugin | project/plugin agent discovery and profile loader | Their own original files | The automatic migration does not write them, and adds no intermediate form or long-term old identity compatibility; a user's active Save and the automatic migration are kept separate |
| must-inspect: all Selection use entries | Session, Automation, Bot, Wiki, Recent/Default/Draft of Todo 96 | The original storage and save timing of each business | Look for the same kind of intermediate-form compatibility, a new empty value reading back an old value, repeated in-memory conversion, and environment failures damaging the original intent; not only checking Subagent |
| invariant-only: actual execution / remote | Subagent child startup, effective resolution on the target Host and the final Registry validation | The specific selection frozen for this run | Does not bypass the final validation, does not change a running request; does not use local config to repair the remote, and adds no pre-send sync |
| invariant-only: off-peak | Off-Peak migration / Ticket | Existing tickets and fixed run selections | Included in the old-read fact audit; the Individual migration must not be applied mechanically and the Ticket binding must not change, and conflicts are ruled separately |

What is shared is identity decoding, the internal Selection and candidate resolution, not the save side effects: a Subagent Save is not the same as Composer send admission, built-in JSON is not the same as Markdown, and a plugin is not the same as a user file. The execution behavior of the main session and scheduled tasks is not refactored on its own in this item.

Desktop continuous / phone replayable, shared-host, workspaceIdentity isolation and the target file system permissions must be kept; remote files are handled by their own execution environment, and cannot be written back at the same local path. This change does not alter layout, theme, internationalization or the message recovery chain.

Graph drift: the current subagents invariant still records the old implementation of "does not write Markdown"; this plan only adds references and does not falsely report that it has switched. After implementation is accepted, sync the graph and `docs/subagents-built-in-model-overrides.md`, and record each place where the old spec and the code are inconsistent, rather than changing the spec directly to match the current code.

## 5. Re-investigation: process table that must be delivered

For each persistent format, record the following columns separately; the same "current field name" does not mean the same format. The scope is the Provider / Model Selection refactor of this round, and does not expand into redoing all data migrations across the repo.

| Entry / file or table | Published old format | Official current format | Intermediate branch never live | Migration entry and trigger | Completion write evidence | Does the official reader / runtime read back old values | Does save rewrite old/intermediate format | Handling / test / second review |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| User directory Subagent Markdown | Sample to be verified | model / thoughtLevel, new Provider value | modelSelection (compatibility definitely removed) | Existing user config initialization / migration phase | To implement | To check call chain by call chain | Currently exists | To execute |
| Project / plugin Subagent Markdown | Original file kept | Official read uses model / thoughtLevel | modelSelection (no compatibility added) | Automatic migration excluded | Verify no automatic write | Included in the read audit, no old identity bypass added | Project explicit Save and automatic migration kept separate | To verify |
| Built-in Subagent state JSON | Old dual map to be verified | builtInModelSelectionOverrides | Identified by published source | Existing prepareRuntimeState | To re-verify | To re-verify | To re-verify | To execute |
| Session / Recent / Draft | Each actual old storage | Each official storage | To list item by item | Compare with Todo 96 | To record | To record | To record | To execute |
| Automation / Bot / Wiki | Each actual old storage | Each official storage | To list item by item | Compare with Todo 96 | To record | To record | To record | To execute |
| Provider config / Account connection | Each actual published old format | Each official config | To check the fields replaced this round | Each existing migration entry | To record | To record | To record | New design conflicts listed separately, not redone along the way |
| Off-Peak | Existing old task records | Current task format | To verify | Existing dedicated boundary | To record | To record | To record | Audit, without changing the ticket contract |

The trace covers at least: migration, official read, settings page display, actual execution, save, restart. It cannot only search the `legacy` name; focus on `new ?? old`, fallback after the new value is invalid, dual-read parsers, RPC resolvers, re-importing on every load, and whether tests lock the old runtime behavior in as correct.

A gap found must be classified: clearly violates a ruled principle and can be fixed directly / conflicts with another ruled boundary and needs discussion / stays only in migration or rollback data and needs no deletion. Code that keeps old fields for migration is allowed to exist, but needs a call boundary and a zero-call proof on the official path. Cross-Todo fixes link to the specific item, and do not build two implementations again.

## 6. Acceptance and execution order

Dimensions: genuinely old format / current format / intermediate form never live; user / project / built-in JSON / plugin read-only; first migration / restart / explicit save; normal write / failure / concurrent edit; online / offline. Only the combinations that change semantics are covered, not laid out as a Cartesian product.

| Case | Preparation and action | Assertion and evidence | Status |
| --- | --- | --- | --- |
| SA97-01 | Two real old string encodings in the user directory, load after restart following migration | Only the Provider value changes, model/level kept; the second load no longer calls the old identity conversion | accepted, pending unit/file integration tests |
| SA97-02 | Migrate the same old selection with not logged in, empty Provider, SSH disconnected | Same output, no account/network/candidate query; the original intent is not blanked | accepted, links to SM96 |
| SA97-03 | Files with same-named strings in the body, comments, unknown YAML fields, different line endings | The exact file diff is only in the target field values; the migration is idempotent and does not rebuild the whole file | accepted, pending file tests |
| SA97-04 | The settings page creates/edits user and project agents, cold start after saving | Writes only the official model / thoughtLevel; Host/Agent decoding consistent; the actual child consumes the matching internal selection | accepted, pending service/Agent integration and Pro E2E |
| SA97-05 | modelSelection in intermediate Markdown | No dedicated compatibility, reverse migration or priority read branch; saving no longer produces that field; tests are not used to demand restoring that format | accepted, pending negative tests and reference review |
| SA97-06 | Other storages already have the current field, the old field conflicts with it; the current value is cleared/unavailable | The official path does not call the old reader and does not revive the old intent; each storage's ruled clearing/corruption handling is kept | accepted, per-entry tests |
| SA97-07 | User directory migration with a simultaneous user edit, or a write failure, then reload | Does not overwrite concurrent content, does not mark a false completion, does not bypass the migration into the old field execution path; keeps the migration failure handling, and does not expand product design for write permissions | accepted, pending file tests |
| SA97-08 | Built-in JSON old dual map migrates and restarts, and a new-version overrides save | The official reader reads only the new fields, and override atomicity is kept; does not change back to the old format along with Markdown | accepted, pending integration |
| SA97-09 | Old files exist in user, project and plugin at the same time, run the initialization migration | Only the user directory files change, project and plugin file bytes are unchanged; no shadow files, no permission changes, no new compatibility execution path for out-of-scope old identities | accepted, pending file integration |
| SA97-10 | Each entry of the audit table: migration complete, then read/execute/save/restart | Old fields are used only in migration, with no intermediate-form compatibility; attach implementation location, test command, result and second review conclusion | accepted, completion gate |

1. Complete the real publication basis and call chains of the audit table, and connect to the existing migration phase within the user directory scope ruled in §3; do not extend to automatic rewriting of projects or plugins.
2. Sync the old clause "Markdown is not automatically rewritten" in Todo 96, and mark this item as the new ruling; the specific effectiveSelection execution integration is still completed by Todo 96.
3. Write the pure conversion / file tests first, then change the unified read/write and the migration boundary; delete unnecessary intermediate format branches, and check actual references before cleaning up exports.
4. Handle the clear gaps per the audit table. Unrecoverable old records keep the established unmigrated boundary, no values are guessed; do not pretend the migration succeeded by keeping an old-read fallback.
5. Complete the settings save and child cold start evidence, using isolated fixtures and not touching colleagues' real data. At implementation follow the Agent/Design/E2E instructions, run `pnpm typecheck`, `pnpm lint`, the related unit tests and the MacBook Pro E2E; record what was not run.
6. For each entry do a second review of "before migration -> write complete -> official read after restart", and keep the tests, diffs and ruling trail. Until the two principles and the table are accepted, this Todo must not be marked complete.

This graph delta only adds references to this plan in model-selection / subagents. There is currently no new UI surface or business owner; the fact invariants are updated after implementation. E2E handoff: use an isolated file fixture with real old field samples; assert the saved artifact and the actual child selection separately, do not replace the on-disk/execution evidence with only a form screenshot, and do not depend on timed sleep.

## 7. Implementation, acceptance and second review (2026-09-08)

| Case | Current result |
| --- | --- |
| SA97-01/02/03 | Pure conversion and file integration pass; the two old encodings migrate offline in a fixed way, BOM/CRLF/comments/body are kept; idempotent after restart, and old files added later can still be imported |
| SA97-04 | The Host/Agent official codec is consistent; 4 items pass in total: three Pro SE create/edit on-disk cases and the I20 cold start child |
| SA97-05 | The intermediate modelSelection has no read/reverse migration branch; the official serializer no longer produces that field, and the negative test passes |
| SA97-06/08 | An empty/bad/missing-level current JSON map does not read back the old dual map; Host/standalone Agent initialization imports and writes to disk first, and the old map remains only for rollback; I20 verifies child/high from the old JSON |
| SA97-07 | Tests of concurrent initialization, write failure retry, external edit before write, and temporary file cleanup pass; it is not claimed that every race window against external editors that do not follow the app file lock can be locked |
| SA97-09 | Three same-content CRLF files in user/project/plugin, with each loader actually called twice in a row, only the Provider identity of the user file changes, and the project/plugin files and their explicit old identities are unchanged; there are also file tests where symlinks and read-only files are not written. No in-memory alias was added for unmigrated identities |
| SA97-10 | The full-domain audit is in the table; found that the Session ordinary codec read back the old thoughtLevel, moved it to a one-way import in SQLite and passed 23 tests. The remaining Wiki boundary was completed by §8; Off-Peak keeps the ruled dedicated exception |

- Expanded regression: root 61 files / 900 cases and Agent 17 files / 201 cases pass; afterwards a red test for a custom: Provider encoding conflict was added and fixed, and the shared Subagent 3 files / 25 cases pass.
- Root typecheck/lint and Agent bootstrap typecheck pass; Lint 41 warnings / 0 errors, with the existing warnings and the 94 legacy cleanup recorded separately.
- The second review deleted the old whole-profile in-memory conversion helper and the Host duplicate parser; the ordinary reader does not check the current connection and does no historical fallback. The internal protocol ModelSelection, the frozen selection while running, the final Registry validation, continuous/replayable and the target Workspace boundary are unchanged.
- Synced the subagents graph seeds and the fact invariants; detailed code, publication basis, exceptions and run evidence are in the audit table. The Worker-local resolution of the explicit Subagent was later completed by Todo99, and is no longer listed as a protocol pending ruling.

## 8. Wiki remaining boundary execution contract (2026-09-09)

- This section replaces the Wiki exception of Todo96, "reading old fields only does in-memory conversion and does not write files". A genuinely old `wiki.json` / `draft.json` enters the explicit migration entry on first load, and after the on-disk write succeeds the official read consumes only `modelSelection`.
- The migration recognizes only the published `generationModel` and `generationOptions.thoughtLevel`. When a new field exists (including null, a bad value, or the never-live intermediate form with an old ID) it is authoritative, the new field identity is not converted, and no value is filled from the old field; when there is no importable old selection it is recorded as processed with null, and no default model is guessed.
- The offline import reuses the existing Provider identity migration, and does not query the account, connection, Registry or View. It only removes the old selection fields, and keeps the page body, directory tree, meta information and unrelated options; the task or draft page files are not rewritten.
- Re-read inside the existing async file lock and decide whether to migrate, then write atomically; ordinary writes and deleting the target file use the same lock. On a migration failure the original file is kept and an error is thrown, and the next normal load can retry; reading an already migrated file again does not write to disk. No background migration scheduling or sync protocol is added.
- The official read still validates the new selection against the current schema. A network/Provider being unavailable must not cause the migrated selection to be blanked, actual generation continues to use the public effective selection resolution, and fixed runs and recovery are not rebound.
- SA97-W01: a genuinely old Wiki/Draft is written to disk on first read, idempotent after rebuilding Storage; SA97-W02: a new field that is empty/bad/intermediate identity does not fall back, unknown fields and the body are kept; SA97-W03: a write failure can be retried, concurrent migration/save/delete does not overwrite or revive; SA97-W04: Pro cold-start reading of an old Wiki, model/level echo, body page switching, stable post-migration file and delete back to empty.

```text
旧文件预读 → 发现旧字段 → 文件锁内重新读取 → 离线导入 → 原子落盘
                              ↑                         ↓
                         与保存/删除同锁          正式 reader 只读新字段
```

### Acceptance and second review results

- Wiki-related 10 files / 146 unit tests pass (including 11 newly added file migration tests); repo-wide typecheck and lint pass (39 existing warnings, 0 errors), and the diff check passes. The assertion "genuinely old structure read does not write to disk" in the existing Authority tests was changed to the latest ruling, and the other assertions that reading the current format does not write to disk are kept.
- SA97-W01/02/03: the independent file tests cover Wiki/Draft offline migration and idempotency after restart, unknown model/level kept, a new field empty/bad/intermediate not falling back, atomic write failure retry, a concurrent read writing only once, the in-lock re-check of save/delete after a pre-read, and a delete during the migration write needing to wait on the same lock.
- SA97-W04: Pro `desktop-e2e-20260909-122856-891` passed 1/1: after the app exited a genuinely old Wiki was injected, the cold start echoed model/high, the first read migrated the file with the body structure unchanged, the file bytes were stable after page switching, and delete went back to empty. No model service was requested.
- Second review correction: keeping unknown options on disk cannot restore the runtime `maxOutputTokens` that Todo94 already revoked. The official reader still removes that deprecated option; the current effective selection, generation freezing, background recovery and the output Limit authority are all unchanged.
- The production change is limited to `repoWikiStorage.ts`; no Account/Provider dependency, timed migrator, protocol change or another selection authority was introduced. The atomic lock only coordinates app processes that follow that lock, and it is not claimed to prevent arbitrary writes by external editors. Both desktop continuous and phone replayable reuse the owning Host Storage, and the message flow and workspaceIdentity are unchanged.
