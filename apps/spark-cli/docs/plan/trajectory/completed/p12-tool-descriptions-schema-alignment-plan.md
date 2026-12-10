# P-12 Tool Descriptions / Schema convergence plan

Date: 2026-06-08

## Goals

Converge the provider-visible surface of the tools Spark currently supports when finally sent to the model provider:

- `tools[].name`
- `tools[].description`
- `tools[].inputSchema`
- whether a tool appears in the final `tools[]` of the main / Explore child request
- the provider-visible description of `Agent(Explore)` that Spark already supports
- the provider-visible system prompt of the Explore Agent / Explore child

This plan does not take internal implementation forms such as the registry, Zod, adapter and schema transform as acceptance targets. Only when a difference arises in whether a tool appears in the final provider body, the tool name, description, JSON schema or child prompt does it enter this round of P-12.

## Frozen decisions

| ID | Decision |
| --- | --- |
| TD-D1 | The model-facing schema/description of `Read/Write/Edit.file_path` is unified as absolute path semantics; whether the runtime internally keeps accepting relative paths is not written into the provider-visible wording. |
| TD-D2 | The field shape of `TodoWrite.priority` / `activeForm` is not adjusted for now; `priority` is kept, and only `content/status`, the status enum and guidance on actively maintaining the todo are filled in. |
| TD-D3 | The `Skill` provider-visible schema changes to the `skill` field; the runtime may accept the old `name` input, but the final tool schema no longer exposes `name`. |
| TD-D4 | `Glob/Grep` are removed from the main provider `tools[]`, and kept only on the Explore child tool surface. `toolAllowlist` can only narrow the current tool pool, and cannot promote an Explore-only tool to main. |
| TD-D5 | `GoalRead` is an expired provider tool and is removed from the provider-visible `tools[]`; goal continuation / verification keep going through the runtime prompt, tool result or the existing goal flow. |
| TD-D6 | `Agent` only covers the Explore subset Spark currently supports; the child system prompt of the Explore Agent is also explicitly converged; unsupported capabilities such as `model`, custom/team/fork/worktree/isolation/cwd are postponed. |
| TD-D7 | The `WebSearch` provider-visible schema/description/native-search branch is temporarily postponed in this P-12 baseline; it was later landed separately by the [WebSearch client tool plan](./websearch-client-tool-implementation-plan.md). |
| TD-D8 | Capabilities Spark is not provider-ready for, such as Read PDF / notebook / SVG / `pages`, are postponed; this round only handles the capabilities already supported by text/image Read. |
| TD-D9 | The `ExitPlanMode` V2 / plan-file approval flow is postponed; the current Spark contract is kept. |
| TD-D10 | `ApplyPatch`, `TodoRead`, `ReadSessionContext`, `Workflow` are kept as Spark-specific tools; only the description/schema are required to be truthful, and no nonexistent capability is declared. |
| TD-D11 | Whether `Skill` enters the child tool surface of other future agents / custom agents is temporarily postponed; for now only the main `Skill` schema is adjusted, and the Explore child does not expose `Skill`. |

## Phase 0 Baseline code facts

This section records the baseline when the plan started, and does not represent the current state after Phase 6 is complete. The final state is per the Phase 6 verification results.

- `registerBuiltInTools(...)` already has an `includeExploreOnlyTools` switch, and `Glob/Grep` are already in the explore-only set; but `AgentRuntime` is constructed with `includeExploreOnlyTools: true` constantly, so the main tool pool still exposes `Glob/Grep`.
- The `EXPLORE_AGENT_ALLOWED_TOOLS` baseline contains `Bash/Glob/Grep/Read/WebFetch/WebSearch/TodoWrite/Skill`; the Explore child tool surface agrees with the goal of "keeping Glob/Grep", but whether `Skill` belongs to the Explore child has not been decided.
- The `GoalRead` baseline still enters `builtInTools` through `targetReadToolEntry`, so it appears in the main provider `tools[]`.
- The `Skill` baseline provider schema is `{ name, args? }`, and the handler also only parses `name`.
- The `file_path` provider schema description of `Read/Write/Edit` baseline still says absolute or relative.
- In the baseline tests there are old expectations locking main to contain `Glob/Grep`, which need to be changed to the new target expectation together with the implementation.

## Non-goals

- Do not adjust WebSearch.
- Do not implement Read PDF / notebook / SVG / `pages`.
- Do not migrate the Todo runtime/session model to `activeForm`.
- Do not add a subagent `model` override or custom agent.
- Do not decide whether `Skill` should enter the child tool surface of other future agents / custom agents; the current Explore child explicitly does not expose `Skill`.
- Do not rewrite the plan mode / `ExitPlanMode` V2 flow.
- Do not change the session store, UI transcript, permission broker, or tool execution side effect behavior, unless a provider schema change requires runtime compatible parsing.

## Phase Gate

After each phase is complete it must stop, deliver the following to the user for review, and only enter the next phase after the user confirms:

1. A summary of this phase's changes and impact.
2. The focused unit test results.
3. The prompt-trajectory e2e output directory for this phase, and a note of which `*.openai_request_body.json` to check.
4. Whether the current provider-visible diff meets expectations, and whether there is any postponed / residual risk.

## Phase 0: Baseline and red-green test preparation

Status: done. The current focused tests are red as TDD expects, and the failure points are that main still exposes `Glob/Grep/GoalRead`; this is the target fix of Phase 1. The prompt-trajectory baseline was generated at `tools/prompt-trajectory/out/p12-tool-surface-phase0/test20260608-163914`.

Goal: lock the current provider-visible tool surface first, so later changes do not rely on eyeballing.

### Checklist

- [x] Update or add focused tests, stating the current target clearly:
  - The main runtime provider `tools[]` should not contain `Glob` / `Grep` / `GoalRead`.
  - Even if the main `toolAllowlist` explicitly contains `Glob` / `Grep`, Explore-only tools cannot be promoted.
  - The Explore child provider `tools[]` should contain `Glob` / `Grep`, and not contain edit/write/agent tools.
  - The provider-native `web_search` behavior is not changed for now, and the related assertions only ensure that this round does not accidentally delete the existing native projection.
- [x] Add or update prompt-trajectory testcases, covering:
  - main basic request tool list。
  - Agent-enabled parent request tool list。
  - Explore child request tool list。
- [x] Record the old assertions that will currently fail, for example the old expectation in `main-tool-pool.test.ts` that main contains `Glob/Grep`.

### Expected files to modify

- `apps/spark-cli/packages/core/tests/main-tool-pool.test.ts`
- `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`
- `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`
- `apps/spark-cli/tools/prompt-trajectory/testcases/p12-tool-surface/*`

### Verification commands

```bash
cd apps/spark-cli
pnpm --filter @spark/core exec vitest run tests/main-tool-pool.test.ts tests/subagent-explore.test.ts tests/tool-contracts.test.ts
pnpm --filter @spark/bootstrap^... build
pnpm --filter @spark/bootstrap build
pnpm prompt-trajectory:testcases -- --cases testcases/p12-tool-surface --out-root out/p12-tool-surface
```

## Phase 1: Tool Exposure convergence

Status: done. The focused tests have turned green; the prompt-trajectory e2e output is at `tools/prompt-trajectory/out/p12-tool-surface-phase1/test20260608-165619`, the parent requests no longer have `Glob/Grep/GoalRead`, and the Explore child request still keeps `Glob/Grep`.

Goal: only change the final provider-visible tool list, and do not adjust tool handler behavior.

### Checklist

- [x] Change the main runtime's `includeExploreOnlyTools` to be on only when `config.toolset === "explore"`.
- [x] Keep the order of `resolveBuiltInToolAllowlist(...)` and the register filter: filter by toolset scope first, then apply the allowlist, ensuring the allowlist cannot promote `Glob/Grep` to main.
- [x] Remove `GoalRead` from the provider-visible built-in tool list.
- [x] Keep the non-provider-visible logic that `target.ts` / the goal runtime needs; delete the provider tool registration, and do not delete the goal continuation / verification capabilities still referenced internally.
- [x] Confirm the Explore child still contains `Glob/Grep`.
- [x] Confirm the Spark-specific `ApplyPatch/TodoRead/ReadSessionContext/Workflow` were not deleted by mistake.

### Expected files to modify

- `apps/spark-cli/packages/core/src/runtime/agent-runtime.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/index.ts`
- `apps/spark-cli/packages/core/tests/main-tool-pool.test.ts`
- `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`
- `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`
- `apps/spark-cli/packages/core/tests/target-tool.test.ts`

### Acceptance criteria

- The main provider request `tools[].name` does not contain `Glob/Grep/GoalRead`.
- The Explore child provider request `tools[].name` contains `Glob/Grep`.
- `toolAllowlist: ["Glob", "Grep"]` does not generate these two provider tools under main.

## Phase 2: Provider Schema hard difference fixes

Status: done. The focused tests and contracts tests have turned green; the prompt-trajectory e2e output is at `tools/prompt-trajectory/out/p12-tool-surface-phase2/test20260608-170424`, confirming that in the parent request the `Skill` schema exposes `skill` rather than `name`, the `Read` provider schema no longer exposes `pages`, `Read/Write/Edit.file_path` use absolute path wording, and the `TodoWrite` description contains proactive / `in_progress` / do-not-mark-complete guidance. The provider-visible restoration of `Read.pages` is recorded as a P-12/Read media-docs postponed item, to be reopened separately after the real PDF/pages capability is complete; the runtime schema temporarily keeps legacy `pages` compatibility.

Goal: handle the differences at the schema layer that directly change the model input contract.

### Checklist

- [x] Change the `Skill` provider schema to `{ skill: string, args?: string }`.
- [x] The `Skill` runtime parser accepts both the old `{ name: string }` and the new `{ skill: string }`, but `inputSchema` projects only the new field.
- [x] The `Skill` handler normalizes internally into `skillName`, so later code does not keep depending on the provider-visible `name`.
- [x] Change the `Read/Write/Edit.file_path` schema description to absolute path semantics.
- [x] If `Read.pages` currently has no real provider-ready capability, it is not added/emphasized this round; if the field still temporarily exists, the description must avoid declaring an unsupported capability as available, and if necessary move it out of the provider schema and keep runtime-only compatibility.
- [x] `TodoWrite` keeps `priority` without adding `activeForm`; fill in `content/status`, the status enum, at most one `in_progress` and guidance on actively maintaining the todo.

### Expected files to modify

- `apps/spark-cli/packages/contracts/src/tools/skill.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/skill.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/read.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/todo.ts`
- `apps/spark-cli/packages/core/tests/skill-tool.test.ts`
- `apps/spark-cli/packages/contracts/src/tools/read.ts`
- `apps/spark-cli/packages/contracts/src/tools/write.ts`
- `apps/spark-cli/packages/contracts/src/tools/edit.ts`
- `apps/spark-cli/packages/contracts/src/tools/todo.ts`
- `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`
- `apps/spark-cli/packages/core/tests/tool-input-normalization.test.ts`

### Acceptance criteria

- The provider-visible `Skill.inputSchema.properties` has `skill` and no `name`.
- The runtime can parse both old and new input when executing `Skill`.
- The provider-visible `Read/Write/Edit.file_path` no longer teaches the model to use relative paths.
- This round did not introduce `activeForm`, `Agent.model`, WebSearch or Read media capability.

## Phase 3: Common Tool Description / Guidance completion

Status: done. The focused tests and the P-12 combined tests have turned green; the prompt-trajectory e2e output is at `tools/prompt-trajectory/out/p12-tool-surface-phase3/test20260608-171828`, confirming that the main / follow-up requests have no old `Glob/Grep` main guidance, and the `Read/Bash/EnterPlanMode/WebFetch` provider-visible descriptions already cover the Phase 3 goals; the parent request still has no `Glob/Grep/GoalRead`, and the Explore child still keeps `Glob/Grep`.

Goal: the description semantics are fully covered, but it is not required to be word-for-word identical.

### Checklist

- [x] The `Read` description fills in guidance for the supported capabilities: prefer Read for a known file path, use Bash `ls` for directories, the default line output semantics, do not speculate on empty files/unreadable results, and do not use Bash `cat` in place of Read.
- [x] The `Write` description fills in: an existing file must be Read first, prefer Edit to modify an existing file, do not proactively create docs/README, and do not add emoji by default.
- [x] The `Edit` description fills in: must Read first, `old_string` uniqueness, restore the real content when using line-number-prefixed Read output, and the boundary of `replace_all` use.
- [x] The `Bash` description fills in: destructive git / hooks / package install / polling / background / timeout / sandbox override guidance; and avoids the main prompt unconditionally requiring use of the nonexistent `Glob/Grep`.
- [x] The `WebFetch` description fills in, only within the current field scope, semantics such as source/quote safety, private/auth URL, redirect, prefer GitHub CLI and MCP preference; no WebSearch/native-search.
- [x] The `AskUserQuestion` description fills in when to use clarification, not replacing plan approval, the Other option being provided by the client, and the usage boundaries of preview/multiSelect.
- [x] If the `EnterPlanMode` description still mentions `Glob/Grep/Read`, adjust it to the facts of the tools available to main: main can use `Read/Bash/Agent(Explore)`; only the Explore child has `Glob/Grep`.
- [x] Keep the truthful wording of Spark-specific tools: `ApplyPatch/TodoRead/ReadSessionContext/Workflow` only describe their own real capabilities.

### Expected files to modify

- `apps/spark-cli/packages/core/src/tool/handlers/read.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/write.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/edit.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/bash.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/webfetch.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/todo.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/ask-user-question.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/plan-mode.ts`
- `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`

### Acceptance criteria

- The main provider `Bash.description` no longer unconditionally points to `Glob/Grep`, which do not exist in main.
- The key behavior guidance of `Read/Write/Edit/Bash/TodoWrite` can all be found in the provider-visible description.
- The description does not declare postponed or unimplemented capabilities.

## Phase 4: Glob / Grep Explore-only Schema and Description

Status: done. The focused tests have turned green; the prompt-trajectory e2e output is at `tools/prompt-trajectory/out/p12-tool-surface-phase4-full-description-20260608-175318/test20260608-175318`, confirming that the parent/follow-up requests still have no `Glob/Grep/GoalRead`, the Explore child request keeps `Glob/Grep`, and the `Glob/Grep` provider schema path wording has the current working directory semantics and `additionalProperties: false`, and the description keeps the complete semantics: fast pattern matching / ripgrep search, mtime sorting, regex/filter/output mode, forbidding Bash grep/rg as a substitute, and handing open-ended multi-round search to the Agent tool.

Goal: provide `Glob/Grep` only on the Explore child surface, and main no longer exposes them.

### Checklist

- [x] The `Glob` schema fields converge to the scope Spark currently supports: `pattern` required, `path` optional, strict object.
- [x] The `Glob` description focuses on fast file pattern matching, modification-time sorting, find files by name patterns, and using the Agent tool for open-ended multi-round search.
- [x] The `Grep` schema fields converge to the scope Spark currently supports: `pattern` required, and the supported fields such as `path/glob/output_mode/-A/-B/-C/context/-n/-i/type/head_limit/offset/multiline` stay truthful.
- [x] The `Grep` description focuses on ripgrep-compatible search, regex, glob/type filter, output modes, not using Bash `grep/rg` in place of the dedicated tool, and using the Agent tool for open-ended multi-round search.
- [x] If the same description is still shared by the registry, it must be confirmed that main can no longer see the `Glob/Grep` tool contract.

### Expected files to modify

- `apps/spark-cli/packages/contracts/src/tools/glob.ts`
- `apps/spark-cli/packages/contracts/src/tools/grep.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/glob.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/grep.ts`
- `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`
- `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`

### Acceptance criteria

- In the Explore child request the `Glob/Grep` schema/description coverage is complete.
- There is no `Glob/Grep` in the main request, so their description is not received.

## Phase 5: Agent Tool Description + Explore Agent Prompt convergence

Status: done. The focused tests have turned green; the prompt-trajectory e2e output is at `tools/prompt-trajectory/out/p12-tool-surface-phase5-agent-full-usage-20260608-182624/test20260608-182625`, confirming that the `Agent` description of the parent request covers the part of the complete usage notes that Spark already supports: description/prompt parameter notes, result relay, trust-but-verify, background/foreground, fresh agent/self-contained prompt, parallel launch and available agents; it also covers open-ended codebase research, stateless child, parent relay, background/parallel usage, and does not expose the `model` / `isolation` fields. The Explore child system prompt covers the read-only file-search/codebase-research specialist, tool priority, the allowed boundary of read-only shell pipelines, final report guidance, and removes the old wrongly forbidden `|` pipe. The Explore child does not write `Skill` guidance and does not expose the `Skill` tool; the main `Skill` tool schema adjustment still belongs to Phase 2.

Goal: converge two provider-visible surfaces at the same time: the description/schema of the `Agent` tool in the main request, and the Explore Agent system prompt in the Explore child request. Do not introduce agent features Spark does not support.

### Checklist

- [x] Change the `Agent` provider description to Explore routing semantics: suitable for open-ended codebase research / locating files / references / answering where/how questions; it should no longer be written as "not suitable for open-ended analysis", which conflicts with the Explore goal.
- [x] The `Agent` description states clearly that Explore is stateless, read-only, the final answer is returned only to the parent, and the parent needs to relay.
- [x] The `Agent` schema keeps exposing only the currently supported fields: `description/prompt/run_in_background/subagent_type: "Explore"`; no `model`.
- [x] Change the identity / role framing of the Explore Agent prompt to read-only file-search and codebase research specialist semantics, while keeping the Spark identity.
- [x] Fill in the read-only critical section of the Explore Agent prompt: forbid creating, modifying, deleting, moving, copying files, forbid temporary files, and forbid Bash commands that change file/process/system state.
- [x] Fix the over-broad ban on `|` in "Using redirect operators (>, >>, |) ..." in the Explore Agent prompt: forbid redirect / heredoc file writing and state-changing commands, but allow a read-only pipeline.
- [x] Make the tool guidance of the Explore Agent prompt consistent with the final child `tools[]`: prefer `Glob` to find files, `Grep` to search content, `Read` to read known paths, and `Bash` only for read-only shell operations; spawning another agent is not allowed.
- [x] Keep the Agent description and the Explore Agent prompt on Spark's real extended tool surface: WebFetch/TodoWrite guidance only describes currently supported behavior; `Skill` is not written into the Explore system prompt and does not enter the Explore child `tools[]`; the exact `WebSearch` / native-search schema and provider-specific request body are postponed in this P-12 baseline, and were later landed separately by the WebSearch client tool plan; the Agent description and the Explore prompt may use semantic `WebSearch` guidance for searching current / post-knowledge-cutoff information.
- [x] Fill in the final answer guidance of the Explore Agent prompt: answer directly, give the evidence file paths, quote code snippets only when necessary, state the gap when the evidence is insufficient, and keep the output compact enough for the parent agent to continue processing.

### Expected files to modify

- `apps/spark-cli/packages/contracts/src/tools/agent.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/agent.ts`
- `apps/spark-cli/packages/core/src/subagent/explore.ts`
- `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`
- `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`

### Acceptance criteria

- When the parent request has `Agent`, its description states clearly the use cases and limits of Explore.
- The system prompt of the Explore child request states clearly that it is a read-only file-search/codebase-research specialist, and covers the read-only boundary, tool priority and final answer guidance.
- The system prompt of the Explore child request does not wrongly forbid a read-only pipe.
- The child request tool list is consistent with the Phase 1 goal.

## Phase 6: Prompt Trajectory E2E and doc wrap-up

Status: done. The focused tests / touched package typecheck / prompt-trajectory e2e / request-body spot check have passed; `tools/prompt-trajectory/out/p12-tool-surface-final-review-20260608-184856/test20260608-184857` is the final Phase 6 evidence. `pnpm typecheck` / `pnpm lint` were blocked at the root or `apps/spark-cli` entry by the local pnpm/turbo environment, and were backed up with touched package `tsc --noEmit` and touched-file `oxlint`; see the blocker details below in this section.

Goal: use the provider-visible request body for the final acceptance, and sync the status of this plan.

### Checklist

- [x] Run the main request testcase, and check `tools[].name`, `Skill.inputSchema`, and the `Read/Write/Edit.file_path` description.
- [x] Run the Agent-enabled parent/Explore child testcase, and check that the parent has no `Glob/Grep/GoalRead` and the child has `Glob/Grep`.
- [x] Check the system prompt of the Explore child request, and confirm that the Phase 5 identity, read-only boundary, tool priority and final answer guidance are all provider-visible.
- [x] Compare the generated `*.openai_request_body.json`, and make sure there is no leak of request top-level / message-level runtime metadata. `AskUserQuestion.metadata.source` is a provider-visible tool schema field, and does not belong to runtime metadata.
- [x] Update the status and verification results of each phase of this plan.
- [x] Merge and record the summary of this round's P-12 implementation under that day's entry in `trajectory-align-log.md`.

### Phase 6 verification results

- Focused core tests: under `packages/core`, `main-tool-pool`, `subagent-explore`, `tool-contracts`, `skill-tool`, `tool-input-normalization`, `target-tool`, 6 files / 36 tests in total passed.
- Focused contracts tests: `packages/contracts/tests/grep.test.ts` 1 file / 1 test passed.
- Touched package typecheck: `tsc --noEmit` of `@spark/contracts`, `@spark/core`, `@spark/bootstrap` all passed.
- Build for trajectory: the `tsc` build of `@spark/contracts`, `@spark/core`, `@spark/bootstrap` all passed.
- Prompt trajectory：`tools/prompt-trajectory/out/p12-tool-surface-final-review-20260608-184856/test20260608-184857`。
- Request-body spot check: the parent request has `Agent/Skill` and no `Glob/Grep/GoalRead`; the Explore child has `Read/Bash/Glob/Grep` and no `Agent/Skill/Write/Edit/ApplyPatch/GoalRead`, and the provider-native `web_search` did not appear in this round's P-12 baseline fixture; the `Skill` schema has `skill` and no `name`; the `Read/Write/Edit.file_path` description is absolute path; the `Agent` schema has no `model/isolation`; the Agent description and the Explore prompt can semantically hint `WebSearch`. The exact `WebSearch` / native-search schema and provider-specific request body were later landed separately by the WebSearch client tool plan; the Explore prompt has no old `|` pipe wrong ban and does not contain `Use Skill`.
- Touched-file lint: the P-12 touched `contracts/core/bootstrap` src/tests files passed `oxlint`.
- `git diff --check`: passed.

Blocker notes:

- root `pnpm typecheck` / `pnpm lint` were blocked by the pnpm deps status check: with no TTY it refuses to clean `node_modules` and exits.
- `pnpm typecheck` / `pnpm lint` of `apps/spark-cli` were blocked by the local `turbo` shim: `apps/spark-cli/node_modules/turbo/bin/turbo` cannot be found.
- The broader package `oxlint src tests` hits existing `max-lines` / unused / optional-chaining problems, for example `core/src/workflow/lifecycle.ts`, `core/src/subagent/runner.ts`, `contracts/src/model/index.ts`, `bootstrap/src/zcode-protocol/session-mapper.ts` and so on, which are not P-12 touched files of this round.

### Expected verification commands

```bash
cd apps/spark-cli
pnpm --filter @spark/core exec vitest run tests/main-tool-pool.test.ts tests/subagent-explore.test.ts tests/tool-contracts.test.ts tests/skill-tool.test.ts tests/tool-input-normalization.test.ts
pnpm --filter @spark/core exec vitest run tests/target-tool.test.ts
pnpm --filter @spark/contracts exec vitest run tests/grep.test.ts
pnpm --filter @spark/bootstrap^... build
pnpm --filter @spark/bootstrap build
pnpm prompt-trajectory:testcases -- --cases testcases/p12-tool-surface --out-root out/p12-tool-surface
pnpm typecheck
pnpm lint
git diff --check
```

If the full `pnpm lint` is blocked by existing untouched problems, the blocking files and the focused lint/typecheck results must be listed in the delivery, and blocked must not be described as passed.

## Risk points

- `Skill.skill` is a provider schema breaking change; the runtime parser needs to accept the old `name`, and it must be checked whether historical tool calls in trajectory/replay can still execute.
- Removing main `Glob/Grep` changes the search path available to the model; it must be confirmed that `Agent` is already exposed when the subagent capability is available, and that Bash/plan-mode guidance no longer requires main to use `Glob/Grep` directly.
- Deleting the `GoalRead` provider tool must not affect the internal prompt or tool result flow of goal continuation / verification; focused tests are needed to ensure the goal runtime still works.
- The `Bash` description is provider text shared by main and Explore; it must avoid being written as a fact unique to one surface, unless in the end only that surface can see it.
- There may be a historical inconsistency between the current `Read.pages` field and the real capability; Phase 2 needs to first confirm whether the handler/provider really supports it, and then decide whether to move it out of the provider schema or change it to postponed-safe wording.

## Execution notes

- After each phase ends it must stop and wait for user review, and not automatically enter the next phase.
- Do not commit automatically; commit only when the user explicitly asks for a commit.
- If code comments must be added, use Chinese to explain the bug/design reason, and do not mention other product names in code comments.
- The plan completion state is marked only after Phase 6 acceptance passes and the status of this plan is updated.
