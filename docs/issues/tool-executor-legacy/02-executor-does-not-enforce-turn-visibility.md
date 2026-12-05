# 02 - Executor does not check turn tool visibility; a hidden tool name the model guesses still executes

Status: needs-triage

## Symptom (code reading)

- The turn's tool list is filtered only at the provider boundary: `getTurnTools` removes this turn's `toolDisallowlist`, auto-task-turn changed tools, etc.; `getTools(model)` removes tools the current mode does not offer.
- The executor looks up tools by registry and does not re-check these rules. When the model calls a tool not offered this turn but still in the registry, from history or a guess, the call executes as usual. Same for MCP tools meant for the App but not the model.

## Evidence

- `apps/spark-cli/packages/core/src/runtime/methods/turn-tool-visibility.ts`: turn filtering only applies to the request tool list.
- `apps/spark-cli/packages/core/src/tool/executor/call-runner.ts`: takes the entry by registry (plus late resolution), with no visibility check.
- The above are code-reading conclusions, not yet reproduced at runtime; HEAD `843cd99740` already behaves this way.

## Impact

When the model calls a tool hidden this turn, the execution result is inconsistent with "tool does not exist". Whether the executor needs a check needs product confirmation.

## Origin

Found 2026-10-30 during the dynamic MCP branch review B2; not introduced by that branch, and that branch does not fix it.
