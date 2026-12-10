# 06 - Startup path treats the backup as the plugin execution root while an install transaction runs

Status: needs-triage

## Symptom

- When a session starts while a plugin install transaction is running (writer still alive), the startup path's plugin discovery reads the backup directory and uses it as the plugin execution root (e.g. `SPARK_PLUGIN_ROOT` points at `.inflight.backup`).
- The dynamic MCP loader does not publish this plugin in the same state. The two paths disagree.

## Evidence

- Startup path: `apps/spark-cli/packages/adapters/src/plugins/marketplace.ts:754` and `:782` call `recoverAtomicTargetSync` (`apps/spark-cli/packages/adapters/src/plugins/atomic-directory.ts:177`). A release-baseline comment says this is an intentional "read the committed generation".
- Spec: `docs/mcp-async-tool-catalog-cache.md:31` requires "during a transaction, the committed source may be identified from backup, but the backup execution path must not be published".
- Isolated-HOME probe: the startup path gets `SPARK_PLUGIN_ROOT=.inflight.backup`; the dynamic loader gets an empty result.

## Impact

A session started mid-install runs the plugin from the backup directory; after the transaction commits, the backup is deleted and the execution path may break (inferred, not reproduced).

## Handling Direction (undecided)

Set the rule together with plugin-load async work. A fix would affect skills and hooks too.

## Origin

Found 2026-10-26 during the dynamic MCP branch review. Present in release baseline `2a04205f08`, not introduced by that branch; that branch does not fix it.
