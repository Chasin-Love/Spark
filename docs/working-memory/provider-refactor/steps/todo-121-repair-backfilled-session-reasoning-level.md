# Todo121: Restore the Reasoning Tier Missed When 0020 Backfilled Session Selections

> Status: 2026-09-11, additional migration 0022 implemented; targeted verification with the production runner/storage Reader and a local review passed, the batch's final delivery re-review is still to be run. Picks up the data-migration miss from [Todo109](./todo-109-database-migration-consolidation-and-rollback-readability.md); does not touch real user databases.

## Problem and Goal

When there was no `runtime/model_selection` entry, 0020 took the last candidate in message order. Old user messages may have `model.variant = max`, while later assistant messages only have the model identity. As a result, the user message's new `modelSelection` kept the tier, but the backfilled Session selection had no options; the new version only reads the Session's new selection, so the tier is empty after restore.

Running the existing 0020 SQL directly reproduced the above for both custom models and Coding Plan GLM. The 140 recoverable statistics provided by the other party only represent their machine, were not independently verified, and are not treated as the full impact scope or acceptance count.

Goal: add one formal migration that only restores the definitely missed tiers. Sessions that kept being used or saved a selection after 0020 ran are skipped outright; no attempt to salvage all historical state, no complex history reconstruction, and no unnecessary defensiveness.

## Final Plan

### 1. One Additional Migration Covers Both User Types

The contents and checksums of 0020 and 0021 are unchanged; no reruns and no ledger edits to bypass validation. The latest session-store number is 0021; before implementing, confirm the latest occupied number and then append, without pre-claiming 0022.

```text
0020 never ran
  → 0020 backfills entries, keeping the messages' historical times
  → the ledger records execution time T
  → 0021
  → the new repair migration

0020 already ran
  → already-run migrations are skipped, keeping the original execution time T
  → the new repair migration
```

Reads `0020_provider_model_selection.time_applied` from `schema_migration` as T. The existing runner executes sequentially within the same startup transaction and writes the ledger after execution, so a first-time upgrade can also use this time directly; no two-track repair flow is needed.

### 2. Skip Sessions Touched After the Migration First

If any of the following holds, skip the whole session:

- `session.time_updated > T`: normal message/content writes update the session activity time.
- The target selection entry's `time_updated > T`: saving a selection alone uses `touchSession: false` and does not update the session time, so the selection entry must be checked separately.

This is a conservative filter using existing write times; it does not build a full operation audit and does not track arbitrary external modification or history restoration. Skipping extra sessions because other operations updated times is acceptable. 0021 only normalizes identities and does not update these times, so it must not be mistaken for later user activity.

### 3. For Untouched Sessions, Restore Only Under These Conditions

1. The entry type is `runtime/model_selection` and the ID is the standard `sessionId:runtime-model-selection`.
2. The entry data has none of the old flat `providerId`, `modelId`, `thoughtLevel`; the new `modelSelection` has a valid Provider/Model identity, and the `options` member does not exist. Existing options (including an empty object, an explicit null, or other values) and explicitly empty selections are not overwritten.
3. Per 0020's ordering convention (`sequence desc, time_created desc, rowid desc`), take the same Session's **last role=user message**; select the last one first, then check whether its `modelSelection.options.reasoningLevel` is a non-empty string. Do not filter for tiered messages first and step over a newer empty selection.
4. Read the identity and tier directly from this user's new `modelSelection`. 0020 already converted the old `model.variant`; no old-field fallback is added.
5. Restore only if the user message identity, normalized by the existing frozen migration rules, equals the entry identity: this includes Provider renames and the 0021-scoped official GLM case rules; no global case-insensitivity for arbitrary Providers/models, and no querying accounts, entitlements, live catalogs, or the Registry.

When matched, only add `data.modelSelection.options.reasoningLevel`, keeping the tier value recorded by that user message, without borrowing this item to add tier-renaming semantics. Mismatched models, a last user message without a tier, bad data, and other non-matching cases are skipped outright.

No parentID inference, no rebuilding Guide/fork/model-switch history, no searching earlier messages for tiers, no rerunning 0020's candidate expression for historical forensics, and no new runtime old-field readback.

### 4. Data and Implementation Boundaries

- Only modify the above position of the target `session_entry.data` in the session store; do not change model identity, other options, old fields, historical messages, body content, tasks, or any activity times.
- Follow the existing startup migration runner, transactions, and ledger. A successful repair is recorded once; a later startup does not rerun.
- Conversion rules are frozen at the migration boundary and must not reference Resolver/catalog implementations that change across versions; keep the SQL simple and do not extend the migration framework.
- Normal Session restore, Registry, and UI are unchanged. Inherit Todo109's highest principle: rollback or rollback-then-upgrade may invalidate the model selection, but sessions/tasks must still open and must not report errors over missing new fields.
- Write tests before implementing; do not operate on real user databases, and do not treat an old checksum validation failure as an ignorable exception.

## Acceptance and review

- [ ] First-time upgrade: a real old-format user has max, assistant has no variant, and no selection entry; after running 0020/0021/the new migration in order, max is restored; cover custom models and Coding Plan GLM.
- [ ] 0020 already ran: the original ledger time is kept, and backfilled sessions not used since can be repaired; confirm 0020 is not rerun.
- [ ] Sessions with new messages/updates after the migration, and sessions that only saved a selection without updating the Session time, are each skipped; cover later tier-less reselection, explicit clearing, and newly created sessions.
- [ ] Old Provider identities and official GLM casing match per the frozen rules; different Providers/models do not borrow tiers, and third-party models get no arbitrary case normalization.
- [ ] A last user message without a tier or an explicit empty selection is not repaired even if an earlier user had max; entries with existing options, old flat selections, invalid JSON/identities are unchanged and do not block content reads.
- [ ] Only the target field is restored: old values, messages, body, and all activity times are asserted unchanged item by item; restart does not rerun, the checksum is unchanged, and a failed transaction leaves no partial repair.
- [ ] Verify the storage Reader/Session cold restore reads the restored tier; check per Todo109's standard that rollback and re-upgrade content stays readable without missing-field errors, and do not treat write-to-disk success as the restore chain passing.
- [ ] Run the related tests, type check, lint, and a full review in batch; do not repeat the full regression for every small item. Close only after checking both user types, the skip scope, the Selection/Provider abstraction, and all entries.

## Investigation Starting Point

- `apps/spark-cli/packages/adapters/src/storage/session-store/migrations/0020-provider-model-selection.ts`
- `apps/spark-cli/packages/adapters/src/storage/session-store/migrations/0021-official-glm-selection.ts`
- `apps/spark-cli/packages/adapters/src/storage/session-store/migration-runner.ts`
- `apps/spark-cli/packages/adapters/src/storage/session-store/repositories/session-entries.ts`
- `apps/spark-cli/packages/adapters/src/storage/session-store/repositories/messages.ts`
- `apps/spark-cli/packages/bootstrap/src/app/session-store.ts`
- `apps/spark-cli/packages/adapters/tests/provider-database-migration.test.ts`

The existing in-memory probes only prove the problem and the filter direction: first-run / migrated-and-untouched cases are selected; later messages, later reselection, different models, existing tiers, last user without a tier, and user explicit empty selections are all skipped. This is not a formal repair implementation or complete regression evidence.

## This Round's Implementation and review

- Confirmed the latest number is still 0021, appended `0022_backfilled_session_reasoning`; 0020/0021 SQL, checksums, and activity times unchanged, no tables/columns added.
- Added 19 real temporary SQLite / startup runner cases, all failing before the fix; after the fix, **3 files / 29 tests pass** in a batch with the original full-store migration and the official GLM migration. Covers first-upgrade with three identities, migrated-and-untouched, later activity/reselection, empty options/null, old flat, mismatch/third-party casing, last user empty/missing tier, bad JSON, bad identity/non-standard entry, whole-transaction rollback on failure with retry, and no rerun on restart.
- The production storage Reader reads the restored tier and the original session title/messages; message, Session, old ledger, and selection entry times are unchanged item by item. The original full-store migration regression keeps verifying that history stays readable when rollback-then-upgrade lacks the new field. No real user database was touched; no full desktop/phone acceptance is claimed.
- Re-reviewed the SQL: select the last user first, then check the tier, without stepping over a newer empty selection; only its new fields are referenced; the frozen identity table matches 0020/0021, with no live Registry/account dependency; existing options are not overwritten, and sessions that kept being used are not repaired.
- Root typecheck, Adapter typecheck, and the architecture gate pass; the new 0022 file passes lint on its own, while the Adapter full lint is blocked by several existing max-lines errors and cannot be treated as all-green. The batch final regression and delivery record are in the [execution ledger](./provider-stabilization-20260911-execution.md).
