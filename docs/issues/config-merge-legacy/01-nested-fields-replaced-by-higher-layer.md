# 01 - a higher-priority config layer wholesale replaces a lower-priority layer's nested fields

Status: needs-triage

## Symptom

`mergeConfigs` expands nested fields only after `Object.assign(result, config)`, by which point `result.xxx` already holds this layer's value, so the lower layer is replaced wholesale instead of merged per key. Only `plugins`, `hooks`, and the `skillOverrides` / `commandOverrides` fixed together with the skill live directory saved the old values first.

Affected fields: `permission`, `network`, `storage`, `features`, `memory`, `modelStream`, `logging`, `toolConcurrency`, `modelAnomalyGuard`, `ui`, `skills`. The `mcp` outer layer is also replaced, while `mcp.servers` is decided separately by `resolveEffectiveMcpServers`.

Example (isolated HOME probe, host passing `mode: "yolo"`, environment variables setting the proxy and storage directory):

| User config                                                         | Current result                          |
| ------------------------------------------------------------------- | --------------------------------------- |
| `permission.allowedTools`, `disallowedTools`, `autoApproveHighRisk` | all back to defaults; user values never take effect |
| `network.caCertFile`                                                | dropped when `SPARK_HTTP_PROXY` is set  |
| `storage.sessionDbPath`                                             | back to the default path when `SPARK_STORAGE_DIR` is set |
| `network.httpProxy`                                                 | dropped when `SPARK_HTTP_TIMEOUT` is set |

Desktop always passes `mode` when creating a session (the `createWorkspaceZCodeApp` call in `apps/spark-cli/packages/bootstrap/src/zcode-protocol/server-operations.ts`), which becomes `cliOverrides.permission` through `createConfigCliOverrides`, so the first row affects every Desktop session.

## Evidence

- Code: `mergeConfigs` in `apps/spark-cli/packages/adapters/src/config/config-merger.ts`.
- Probe: the user config wrote the fields above, `createConfig` carried `cliOverrides.permission.mode` plus `SPARK_HTTP_PROXY` and `SPARK_STORAGE_DIR`; after switching to per-key merge, the three permission fields, `caCertFile` and `sessionDbPath` all started taking effect.

## Impact

Per-key merging changes product behavior and needs item-by-item decisions:

- Permissions: a user-written `autoApproveHighRisk: true` and the approval-free list would start taking effect in Desktop sessions, a permission loosening; `disallowedTools` would start taking effect, rejecting the corresponding tools.
- Network: a defunct `caCertFile` path would start being read, possibly failing every request.
- Storage: a user-configured `sessionDbPath` would start taking effect in beta and docker environments.
- The other fields (`ui`, `logging` and so on): per-key merging is a fix, for example `--locale` would no longer wipe the theme.

## Handling direction (undecided)

Decide "per-key merge" or "higher-priority layer decides wholesale" field by field, write it into `apps/spark-cli/docs/design/v2/architecture.md` §1.4, then change `mergeConfigs` and add regression tests. `permission` needs product and security together to confirm whether the user's permission lists are kept when the host passes `mode`.

## Source

Found during the 2026-11-11 skill live directory review. It already existed in the release baseline and was not introduced by that branch; that branch only fixes `skillOverrides` and `commandOverrides`.
