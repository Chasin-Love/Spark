# Desktop storage profile rollback

## Decision

Roll back the Desktop storage profile isolation introduced by `2a9e692862` and adjusted by `8e3a2ded32`,
plus the Local Host → Agent CLI path coverage `59548dc60a` added for that isolation.

The rollback restores these historical semantics:

- Desktop, Host and the bundled Agent share `~/.spark` as the default user data directory.
- No more choosing `.zcode-dev`, `.zcode-beta` etc. based on source development, Stable or Preview.
- The settings page `dataBaseDir` still reaches the Host only through the existing `SPARK_DATA_BASE_DIR`, for App data migration.
- The Host never injects `SPARK_STORAGE_PROFILE`, `SPARK_STORAGE_DIR` or `SPARK_HOME` into child processes.
- User-level session, plugins, agents, commands, skills, logs and rollout keep using the existing
  `~/.spark` data, avoiding the appearance of lost history after an upgrade.
- The `.spark/*` paths inside the workspace stay unchanged.

## Root cause

The storage profile injected the App custom data root into the Host as an exact `SPARK_STORAGE_DIR`, and
that environment was then inherited by CLI resource scanning and Agent child processes. The user's existing resources still lived in `~/.spark`, so
sessions, plugins, subagents and commands all went missing at runtime. 3.7.2 overrode the CLI root only at the Agent spawn boundary, leaving
Host/UI and the Agent reading two different directory sets, unable to fully restore historical data.

The rollback implementation must also clean up every import of the deleted storage profile modules, and make the retained E2E path
helper explicitly return `.spark` under the isolated HOME. Restoring only the call sites while leaving static references to `zcode-storage-root`
would fail the bundled Agent CLI at the TypeScript build stage; deleting the E2E helper's old exports while keeping
its callers would fail the repo typecheck.

## Acceptance

| Case | Condition | Expectation |
| --- | --- | --- |
| STORAGE-ROLLBACK-001 | Start the Host from any Desktop run form | No storage profile, exact storage root or `SPARK_HOME` injected |
| STORAGE-ROLLBACK-002 | The user configures an App custom `dataBaseDir` | App data migrates per existing logic; CLI user resources still read from `~/.spark` |
| STORAGE-ROLLBACK-003 | Stable/Preview/source development access the same user resources | session, plugins, agents, commands, skills all keep using `~/.spark` |
| STORAGE-ROLLBACK-004 | Open a workspace containing `.spark` config | Project-level agents, commands, skills paths unchanged |
| STORAGE-ROLLBACK-005 | Build the bundled Agent CLI and run the repo typecheck | adapters no longer reference the deleted storage profile modules; the E2E helper fixedly resolves `.spark` under the isolated HOME; both checks pass |
