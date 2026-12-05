# Todo 37: Retire the Unreleased Model Usage Database Column Rename

> Status: implemented
>
> Date: 2026-08-28
>
> Source: downgrade compatibility review before the Provider Refactor launch

## 1. Background

The Provider Refactor consolidated the reasoning level in the domain from the ambiguously named `variant` to `reasoningLevel`. Commit
`8c55290f1f` completed the domain naming cleanup while also adding a SQLite migration:

```sql
alter table model_usage rename column variant to reasoning_level;
```

This physical column rename changed neither the data meaning, query capability nor product behavior; it only aligned the database column name with the new domain field. It would make a database that ran the new migration
unwritable by old versions: old versions still write to `model_usage.variant`, so after a downgrade they would hit a missing-column error.

This change was never officially released; only a very small number of development or trial environments ran that migration. There is no need to permanently add a reverse
migration, dual-column compatibility or runtime Schema probing for an unreleased physical naming change.

## 2. Adjudicated Goals

The database keeps the existing physical column name, and the domain keeps using the already-consolidated accurate name:

```text
ModelUsageRecord.reasoningLevel
              |
              | Repository mapping
              v
model_usage.variant
```

The specific rulings:

1. Delete the `0019_model_usage_reasoning_level` migration;
2. `model_usage` permanently keeps using the `variant` column, with no new `reasoning_level` column;
3. The `reasoningLevel` naming already adopted in the domain, protocol and Runtime stays unchanged;
4. The Usage Repository writes `reasoningLevel` into the database's `variant` column;
5. No database reverse migration is added;
6. No `variant/reasoning_level` dual-column compatibility, column-existence probing or startup auto-repair is added;
7. The few environments that already ran this unreleased migration are repaired manually by the maintainer;
8. `0019_model_usage_reasoning_level` is kept in the historical record as a retired development-time ID; later official migrations do not reuse that ID.

## 3. Implementation Scope

### 3.1 Retire the Physical Schema Change

- Remove `0019_model_usage_reasoning_level` from `SQLITE_MIGRATIONS`;
- New databases still get `model_usage.variant` from `0010_usage_observability`;
- Update the migration order and idempotency tests, no longer treating `0019_model_usage_reasoning_level` as an official migration;
- Check production SQL to ensure there are no reads or writes of `model_usage.reasoning_level`.

### 3.2 Preserve Domain Semantics

- `ModelUsageRecord`, Runtime, Telemetry and callers keep using `reasoningLevel`;
- Do the naming mapping only at the SQLite Usage Repository boundary;
- Do not reintroduce the domain field `variant`, and do not merge model identity and reasoning level back into one concept.

### 3.3 Manually Repair Already-Affected Environments

The manual repair is not a repository migration and does not run automatically at app startup. Before operating you must exit Spark and back up the corresponding SQLite file:

```sql
BEGIN IMMEDIATE;
ALTER TABLE model_usage RENAME COLUMN reasoning_level TO variant;
DELETE FROM schema_migration
WHERE id = '0019_model_usage_reasoning_level';
COMMIT;
```

Execute this SQL only on databases confirmed to contain `reasoning_level` and to have recorded `0019_model_usage_reasoning_level`. Unaffected production or development environments
must not run that SQL.

## 4. Explicitly Out of Scope

- Do not publish a `reasoning_level -> variant` reverse migration;
- Do not support both physical columns in the Repository at the same time;
- Do not read `pragma_table_info` at startup and guess the database shape;
- Do not delete or rebuild the `model_usage` table;
- Do not change the existing usage data meaning or retention policy;
- Do not use this to adjust other Session Store tables, columns or migrations;
- Do not roll back the `reasoningLevel` domain naming already completed by the Provider Refactor.

## 5. Test Plan

1. Update the failing tests first, then modify production code;
2. Create a new SQLite Session Store, assert the migration list ends at the current official migration, without the retired `0019`;
3. Use `pragma_table_info(model_usage)` to assert `variant` exists and `reasoning_level` does not;
4. Write data with a `ModelUsageRecord` carrying `reasoningLevel`, assert the value correctly lands in `variant`;
5. Cover the upsert of the same usage record, confirming conflict updates still write the correct column;
6. Run the adapters Session Store and Usage Query targeted unit tests;
7. Run the related package typecheck;
8. Finally run root `pnpm typecheck`, `pnpm lint` and `git diff --check`.

## 6. Completion Criteria

- The branch relative to `origin/staging` contains no SQLite table or column changes;
- Fresh databases and unaffected existing databases keep using `model_usage.variant`;
- Domain code keeps expressing only `reasoningLevel`;
- After a downgrade, an old version does not fail to write because this branch renamed `model_usage.variant`;
- The repository has no automatic reverse migration, dual-column compatibility or runtime Schema guessing;
- The manual repair steps for affected environments are confirmed by a rehearsal on a temporary database, but do not enter the official migration chain.

## 7. Implementation Record

- `0019_model_usage_reasoning_level` has been removed from the official migration chain; new databases still get
  `0010_usage_observability` creating `model_usage.variant`;
- The Usage Repository maps the domain field `reasoningLevel` to the physical column `variant` at the single persistence boundary; the domain contract was not rolled back;
- Session Store tests have pinned the migration list and real table structure, covering the first write and same-ID upsert;
- Production code has been audited: there is no `model_usage.reasoning_level`, dual-column compatibility, Schema probing or automatic reverse repair;
- The manual repair SQL of section 3.3 of this doc has been rehearsed on a temporary SQLite database, confirming the original usage values are preserved and the `0019` record deleted.
