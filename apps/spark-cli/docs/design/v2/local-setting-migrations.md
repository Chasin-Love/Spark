# Local Settings And SQLite Migrations

## Goal

Spark needs a durable local state layer for project-scoped runtime choices, while keeping hand-authored config files declarative. The current users are project permission rulesets and project permission mode. Model selection and reasoning are intentionally not global local settings: configured defaults, App Recent, sparse Session Selection, and Active Model each have their own documented owner.

This layer also needs ordered SQLite migrations so users can safely jump versions without relying on ad hoc `create table if not exists` blocks.

## Storage Boundary

The table is named `local_setting` because it stores local mutable state, not source-controlled project config.

```sql
create table local_setting (
  scope text not null,
  scope_id text not null,
  namespace text not null,
  key text not null,
  value text not null,
  schema_version integer not null,
  time_created integer not null,
  time_updated integer not null,
  primary key(scope, scope_id, namespace, key)
);
```

Initial keys:

| Scope     | Scope ID   | Namespace    | Key       | Value                    |
| --------- | ---------- | ------------ | --------- | ------------------------ |
| `project` | project id | `permission` | `ruleset` | `PermissionRuleset` JSON |
| `project` | project id | `permission` | `mode`    | `{ "mode": "build" }`    |

The table is generic, but callers should not read or write arbitrary keys directly. Adapters expose typed methods, and each namespace/key pair gets runtime validation when it becomes part of public behavior.

Older builds may have written `user/default/model/reasoningLevel`. Current code ignores that row; it is not migrated into a Selection because doing so would turn an obsolete global preference into an explicit model option.

## Migration Ledger

SQLite migrations use a ledger table:

The `0024_session_database_identity` of R3 takes over the `forge_database_identity`
that the Source Server once created directly. Agent and Source reuse the frozen SQL and bookkeeping primitives through `@spark/shared/sqlite-migrations`,
keeping the checksum algorithm and error types of the existing migrations.
When the Agent has not started yet, Source applies only that independent additional-table migration; the later Agent initialization fills in its own
other versions. In both orders it is recorded once in the same `schema_migration`. The structural takeover keeps the existing
identity and does not generate a new generation; the choice of generation, backup lineage and recovery rules still belong to the Source merge plan.
An SQL or bookkeeping failure inside the transaction rolls back; history records are not modified and success states are not written by hand.

```sql
create table schema_migration (
  id text primary key,
  checksum text not null,
  app_version text,
  time_applied integer not null
);
```

Migration rules:

- Migrations are append-only and run in deterministic order.
- The CLI migration registry uses unique full IDs and unique four-digit numeric prefixes in increasing order. Registry tests enforce these rules before release.
- Each migration declares the CLI version that introduced it; future migrations use their own version while historical entries keep their original version. This is not the running desktop version.
- Each migration is wrapped in `begin immediate` / `commit` so concurrent CLI startups serialize schema writes.
- Applied migrations are checked by `id` and `checksum`. A checksum mismatch is a startup error because historical migration SQL must not be edited in place.
- Migration SQL must be idempotent where practical, because old databases can already contain tables created by pre-ledger builds.
- The ledger records a migration only after its SQL succeeds.

## Startup Migration Gate

SQLite schema migration is a startup gate. After config and database path resolution, but before runtime, provider, model, MCP, TUI, Spark app-server, or session command logic is initialized, bootstrap must open the SQLite store and finish all pending migrations. Later layers receive a migrated store; they must not continue with an unverified schema.

Fast paths that do not need local state, such as `--help`, `--version`, and `doctor`, may skip the gate. Any path that reads or writes session, permission, local setting, input history, workflow, or Spark app-server state must pass the gate first.

Startup behavior by entrypoint:

| Entrypoint                   | Migration timing                                            | Output behavior                                                                                                                                                         | Failure behavior                                                           |
| ---------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| prompt / non-interactive CLI | Before app construction and before model adapter creation.  | Normal CLI errors go to stderr; verbose mode may include cause/stack.                                                                                                   | Return exit code `1`; do not create runtime.                               |
| TUI                          | Before entering the full-screen TUI.                        | Avoid raw stderr while the TUI owns the screen. Pre-TUI status may use the controlled stderr path; failures are printed as ordinary CLI errors before entering the TUI. | Return exit code `1`; do not call `runTui`.                                |
| Spark app-server             | Before `forge app-server --stdio` accepts protocol traffic. | Never write migration progress to stdout, because stdout is the protocol stream. Default to structured logs; failures may be summarized on stderr.                      | Return exit code `1`; do not establish the app-server protocol connection. |

The storage adapter still owns the actual SQLite transaction and checksum checks. Bootstrap owns the ordering: migration is a named, observable startup stage and blocks all later side effects.

Migration errors are structured around stable categories where possible:

- `open_failed`: SQLite file or parent directory could not be opened or created.
- `checksum_mismatch`: an applied migration checksum differs from the current migration SQL.
- `sql_failed`: migration SQL failed after the migration transaction began.

Errors preserve the original cause and include the database path plus migration id when known. CLI and Spark app-server entrypoints format these errors at their boundary instead of calling `process.exit` from the adapter.

## Provider Data Migration (Todo109)

Keep the staging `0019_dwf_journal` and its historical checksum; afterwards append
`0020_provider_model_selection`, executed inside the same startup gate, and no longer migrated ad hoc when restoring a session.
It only adds JSON members: the Session's current selection, the User/Assistant historical model source, model switching and the new structure of
Subtask Part. Old members and old values are kept, and the historical execution identity is not reinterpreted by the current account.
The model and mode not recorded in `session_input` are not guessed; other tables are not rewritten by this conversion.

```text
Old DB → startup migration/transaction → new-field Reader → display/execution boundary
        Old values kept as is           Missing config can be re-chosen, content still readable
Rollback writes the old format → upgrade again → an already recorded migration is not rerun and old fields are not read one by one to backfill
```

Storage uses independent members to avoid old/new same-name conflicts: model switching uses `fromModelSelection` /
`toModelSelection`, and Subtask uses `modelSelection`. The adapter unpacks them into the logical fields of the existing Port,
and Core does not read the old fields. Only the necessary writes are kept for the content readability of the frozen old reader: the new
User's `model` object and the `toModel` object of model switching; updating an existing record keeps its original old values,
and config is not continuously double-written. fork/copy is done by the adapter copying the old snapshot at the original record coordinates, and the business layer does not interpret old config.

This section only constrains the Provider refactoring; the compatibility stage of the existing permission migration below is not in the scope of this change.

## Permission Migration

The old `permission(project_id, data)` table is migrated into:

```text
project/<project_id>/permission/ruleset
```

The backfill uses `insert or ignore` so repeated startup cannot overwrite newer `local_setting` rows with stale legacy data.

During the compatibility phase:

- Reads check `local_setting` first and fall back to the old `permission` table.
- New writes go to `local_setting`.
- The old table remains in the database until a later cleanup migration removes fallback support.

## Tests

- Fresh databases apply all migrations and record their ids in order.
- Reopening a migrated database does not duplicate ledger or `local_setting` rows.
- A database with only the legacy `permission` table backfills rulesets into `local_setting`.
- A recorded migration checksum mismatch fails startup.
- App bootstrap opens the migrated session store before model adapter, runtime, MCP, or TUI initialization.
- app-server startup migration failure prevents Spark app-server connection and does not write progress to stdout.
- TUI startup migration failure returns before entering the full-screen TUI.
