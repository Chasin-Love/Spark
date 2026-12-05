# 01 - Scheduled tool execution drops `offPeakTurn`, breaking the executor check on off-peak turns

Status: needs-triage

## Symptom (code reading)

- `executeToolSchedule` reassembles execution options per parallel group, passing only automationTurn, automationId, signal, traceContext, subagentModelOverride, model, toolSearch (and the added responseId), never `offPeakTurn`.
- `executeToolBatch` in the same file passes `offPeakTurn` when batching. The main loop takes the schedule path, so `assertNotOffPeakTurn` in the handler always reads `undefined` on off-peak execution turns.

## Evidence

- `apps/spark-cli/packages/core/src/tool/executor/batch-runner.ts`: the options object `executeToolSchedule` passes to `executeBatch`.
- `apps/spark-cli/packages/core/src/tool/handlers/off-peak.ts`: `assertNotOffPeakTurn`; callers `OffPeakCreate`, `Workflow`.
- HEAD `843cd99740` and `origin/staging` both miss this item. The above are code-reading conclusions, not yet reproduced at runtime.

## Impact

The provider side already hides tools like `OffPeakCreate` on off-peak execution turns; only this second check is broken. If the model guesses the tool name and calls it directly, an off-peak turn can create another off-peak task.

## Handling Direction

Add `offPeakTurn` to `executeToolSchedule`'s options, plus a regression test that walks the schedule path.

## Origin

Found 2026-10-30 during the dynamic MCP branch review B2 (executor late resolution); not introduced by that branch, and that branch does not fix it.
