# System Prompt Assembly Historical Plan

Date: 2026-06-02

Status: the main body is implemented. This document is a historical completion record, and is no longer used as an executable implementation plan.

Related commits:

- `5f073d6a feat(forge-cli): align system prompt assembly`
- `37de3682 fix(forge-cli): align provider-visible prompt identity`
- `523f1332 fix(forge-cli): align git system context prompt`

## Original goals

Within the active system prompt slice, determine the content, structure and order of the system prompt that forge-cli finally sends to the model provider:

- P-01: stable Spark CLI/product identity prefix.
- P-02：default stable system body。
- P-03: the custom prompt semantics of `systemPrompt` (replace the default body, keep the CLI prefix and request-level context).
- P-04: the first batch of active dynamic system sections: `session_guidance`, `language`, `output_style`, `frc`, `summarize_tool_results`.
- P-05: the git/env_info/project_context provider-visible context strategy.

Not implemented within this slice: request-level `userContext`, follow-up attachments, P-12 tool schema text, P-13 ToolSearch, postponed MCP instructions, auxiliary/side request prompt chrome.

## Completion status

| Slice | Status | Result |
| --- | --- | --- |
| SP-S1 CLI prefix + stable body | Done | The provider-visible request body uses a separate first system message to carry the Spark CLI prefix; the stable body starts from `# Agent Identity`, without repeating the prefix sentence. |
| SP-S2 custom prompt semantics | Done | `systemPrompt` takes the custom path: keeps the Spark CLI prefix and the request-level/meta-user context, skips the default stable body, dynamic system sections, `env_info`, the git snapshot and `project_context`; the separate `overrideSystemPrompt` input has been removed, to avoid a second override semantics. |
| SP-S3 active dynamic sections | Done | Added `session_guidance`, current-prompt-language guidance, `output_style`, FRC, `summarize_tool_results`, and output them in the relative order of "active dynamic system section order" below. |
| SP-S3 postponed dynamic sections | Done as absence | `scratchpad`, `token_budget`, MCP instructions, and dynamic sections for which Spark has no corresponding feature generate no empty placeholder. |
| SP-S4 git/env_info/systemContext | Partial | `env_info` has converged to env_info_simple, and the git branch/status/commits have been split into an independent gitStatus systemContext message inserted after the dynamic system; the full decision background and provider-visible position of `project_context` and `systemContext` will be expanded separately later. |
| SP-S5 prompt-trajectory evidence | Manual evidence | The `system-prompt-basic` testcase and the `git-system-context-check` out request body have been used for manual confirmation of the provider-visible order; the automatic comparison capability of `expect.json` is not extended for now. |

## Final Provider-Visible Shape

Default main session:

```text
messages:
  [0] system: Spark CLI prefix
  [1] system: stable body beginning with # Agent Identity
  [2] system: selected dynamic system sections
  [3] system: optional gitStatus systemContext snapshot when cwd is a git repository
  [4...] user meta context / conversation messages
```

custom body：

```text
messages:
  [0] system: Spark CLI prefix
  [1] system: custom system body from systemPrompt
  [2...] user meta context / conversation messages
```

active dynamic system section order:

```text
session_guidance
memory
env_info_simple
language
output_style
frc
summarize_tool_results
```

## Implementation Evidence

| Area | Evidence |
| --- | --- |
| ContextBuilder boundaries | `apps/spark-cli/packages/core/tests/context-builder.test.ts` covers separate prefix/stable/dynamic/git systemContext messages, custom body, default semantic anchors, current-prompt-language guidance, output style framing, FRC and summarize conditions. |
| Runtime request shape | `apps/spark-cli/packages/core/tests/runtime-trace.test.ts` covers `systemPrompt`, no request-time context prefix mutation after MCP initialization, and multi-turn request shape with dynamic sections plus MCP tools. |
| Bootstrap locale boundary | `apps/spark-cli/packages/bootstrap/tests/session-persistence.test.ts` covers UI locale detection/persistence while keeping provider-visible language guidance independent of locale, plus model refresh and resume-time git systemContext snapshot stability. |
| Prompt trajectory | `apps/spark-cli/tools/prompt-trajectory/testcases/system-prompt-basic/` and `apps/spark-cli/tools/prompt-trajectory/out/git-system-context-check/trajectories/0001.openai_request_body.json` provide manual provider request-body inspection evidence. |

Focused validation used for this slice:

```bash
pnpm --filter @spark/core exec vitest tests/context-builder.test.ts tests/runtime-trace.test.ts tests/runtime-hooks.test.ts tests/runtime-memory.test.ts tests/mcp-runtime.test.ts --run
pnpm --filter @spark/bootstrap exec vitest tests/session-persistence.test.ts --run
pnpm --filter @spark/prompt-trajectory typecheck
```

## Residual Follow-Ups

| Item | Status | Note |
| --- | --- | --- |
| SP-S4 project_context / systemContext background | Follow-up | The decision background at the time, the `systemContext` semantics, the Spark `project_context` provider-visible surface, and whether to keep converging need to be expanded separately later. |
| Auxiliary / side request prompt chrome | Out of scope | Not an acceptance criterion of this system prompt active slice; it should be handled in the separate auxiliary request / P-36 / P-37 documents. |
| Prompt-trajectory `expect.json` automation | Skipped | Currently only manual request-body evidence is kept; automatic comparison is not implemented in this cleanup. |
| Full repo checks | Not recorded here | This historical record lists only focused validation; the repo-wide `pnpm typecheck` / `pnpm lint` results are not proof of completion of this historical plan. |

## Completion Notes

- The original executable checklist was removed, to avoid later agents wrongly re-implementing or re-committing by the old steps.
- The intermediate code snippets in the old plan were removed; the final implementation follows the current source and tests.
- If SP-S4 or the auxiliary request is pursued later, a separate plan should be created/updated, rather than reusing this document.
