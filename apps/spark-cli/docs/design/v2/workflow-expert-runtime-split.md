# Expert Workflow Runtime Split

## Purpose

`packages/core/src/workflow/expert.ts` is the public entry of the expert workflow, but it cannot keep carrying all responsibilities.
This split only adjusts internal module boundaries, and does not change workflow behavior, the store contract, event payloads, the graph record
shape, artifact paths or public exports.

## Boundaries

- `expert.ts` keeps a compatibility facade, and continues to export `ExpertWorkflowRuntime`, `WorkflowRuntime`,
  `formatExpertWorkflowStatus`, `DEFAULT_EXPERT_WORKFLOW_STRATEGY` and
  `createExpertWorkflowDefinition`。
- The Runtime public API is only responsible for the command entry and runtime orchestration, and does not parse model JSON directly.
- The Parser only normalizes model text into workflow contract data, and does not write the store, emit events or modify the snapshot.
- The Prompt/formatter/report builder only generates text, and does not read the adapter or write artifacts.
- The Snapshot helper only does immutable state transforms; store writes and graph record/event emission are concentrated in the runtime service.
- The Phase runner is only responsible for the state, artifacts and session link of an ordinary agent phase.
- The Scheduled phase bridge is only responsible for connecting `WorkflowGraphScheduler` to the agent runner/store, and must not modify the scheduler contract.
- The Critic loop is only responsible for the final critic verdict, node reopen and rerun decisions, and does not parse loose JSON directly.
- All asynchronous execution must continue to propagate `AbortSignal` and `TraceContext`.

## Invariants

- The built-in expert workflow phase order, default strategy and default artifact paths are unchanged.
- `sessionLinks` are still derived from activities by `deriveWorkflowSessionLinks`.
- The graph record payloads such as `graph_seeded`, `node_prompts_updated`, `reopen_node`, `update_status`
  stay compatible with the old version.
- `run_started`、`phase_started`、`workflow_session_linked`、`artifact_written`、
  The workflow events such as `phase_completed`, `critic_*`, `run_completed`, `workflow_paused` keep their original semantics.
- `startBackground` still returns a backgrounded run snapshot, and manages later cancellation with the internal abort registry.
- The parser must keep legacy/loose field compatibility, for example `node_name`, `reopen_proposals`,
  `collection_node_ids`、`nodePrompts`、fenced JSON。

## Verification

- `pnpm --filter @spark/core test -- tests/expert-workflow.test.ts tests/workflow-lifecycle.test.ts`
- `pnpm --filter @spark/core typecheck`
- `npm run lint:count`
- `npm run lint`
- `npm test`
