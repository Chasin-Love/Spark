# Subagent Provider-Visible Prompt Assembly Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** converge the provider-visible system prompt assembly of Spark subagent child requests to the unified ordinary-subagent shape, while keeping `system[0] = "You are ZCode, an interactive coding agent"`; the agent-specific body of Explore/general-purpose takes only the single frozen text in tests as its baseline.

**Architecture:** add a subagent-specific context builder that directly generates the child runtime's `ContextBuildResult`, avoiding running the main-thread `ContextBuilder` first and then overwriting system messages. Explore, general-purpose and custom agents all go through `ZCode prefix + agent-specific prompt + common Notes + env/model context`, where the Explore/general-purpose agent-specific prompt body uses only the single frozen text; common Notes and env/model context follow the fixed `agentPrompt + common Notes + env/model context` segmentation, but the env/model context data source, fallback and formatting preferentially reuse the current main runtime/context builder logic.

**Tech Stack:** TypeScript, Vitest, `AgentRuntime`, `MessageHistoryImpl`, provider-visible request capture through mocked `modelAdapter`.

## Global Constraints

- This plan only handles subagent provider-visible prompt assembly; it does not modify the parent-side `Agent` tool schema/description, child `tools[]` schema, `SendMessage`, background notification, teammate, worktree isolation, or fork/repl hydration.
- `system[0]` must keep the existing Spark product prefix: `You are ZCode, an interactive coding agent`.
- Hard requirement: the agent-specific prompt body of Explore and general-purpose uses only one frozen text (governed by the exact assertions of `subagent-explore.test.ts` / `subagent-prompt-assembly.test.ts`); no text variants by model, provider or channel, and no mixing in historical versions or Spark temporary experiment-branch text.
- The punctuation, line breaks and operational wording of the Explore/general-purpose body are all provider-visible acceptance content; apart from Spark product-name replacement and Spark's current tool-name differences, do not make "close enough" rewrites.
- Apart from `system[0]`, the ordinary subagent system body is organized in a fixed structure: agent-specific prompt, common subagent Notes, env/model context; the env/model context field values, fallback, shell display, git repo detection and model-name formatting follow the current main runtime/context builder logic.
- Do not fabricate data main does not currently have; only data main can already provide or is already provider-visible may enter the subagent env/model context.
- Do not add extra identity narrative like "you are a subagent"; only keep the existing operational hints such as `Agent threads...` and `parent agent reads your text output...`.
- The provider-visible request body is the acceptance surface; do not only assert runtime config or intermediate objects returned by helpers.
- Use local semantics for naming; do not use external product names in code identifiers, comments or test names.
- No automatic commit; after implementation leave only reviewable working-tree changes.

---

## Scope

### In Scope

- The order and content of child `system` messages:
  - `system[0]`: Spark CLI prefix
  - `system[1]`: agent-specific prompt
  - `system[2]`: common subagent Notes
  - `system[3]`: env/model context
- Remove the embedded Notes/env/model context from the Explore prompt.
- general-purpose and custom profile prompts also append the same common Notes/env/model context.
- The child request no longer triggers `ContextBuilder`'s custom prompt branch because of a `systemPrompt` string, nor overwrites the main builder result afterwards via `systemMessages`.
- Tests capture the final child provider request and assert the exact shape of `messages.filter(role === "system")`.
- During execution, double check whether the Explore/general-purpose agent-specific body still matches the frozen text; if drift is found, this round must fix the text first before continuing the system-message split and assembly convergence.

### Out of Scope

- `Agent` tool provider-visible input schema and description.
- `Task` runtime alias / provider-visible filtering。
- child tool allowlist / disallowlist / MCP required server semantics.
- `SendMessage`'s provider-visible schema, result text and child-injected text.
- background `<task-notification>` and idle wake.
- The full implementation of read-only agents omitting project instruction files, agent memory, appended subagent system prompt, fork/repl hydration, teammate/worktree isolation.
- Introducing subagent prompt text variants by model, provider, channel, historical version or experiment branch.

## Current State Summary

Current path:

- `apps/spark-cli/packages/core/src/runtime/methods/subagent.ts`
  - Compute `systemPrompt: string` inside `runExploreAgent`.
  - For Explore with an empty profile `systemPrompt`, call `buildExploreSystemPrompt(...)`.
  - The child `AgentRuntime` enters `ContextBuilder` through the `systemPrompt` config.
- `apps/spark-cli/packages/core/src/context/builder.ts`
  - When `customSystemPrompt` exists, output:
    - `system[0] = buildCliPrefixSection()`
    - `system[1] = "\n" + customSystemPrompt`
  - Also skip the default identity/dynamic/env/git/output style system sections.
- `apps/spark-cli/packages/core/src/subagent/explore.ts`
  - The current `buildExploreSystemPrompt(...)` contains the Explore agent prompt, common Notes and env/model context at once.
- `apps/spark-cli/packages/core/src/agent/message-history.ts`
  - `MessageHistoryImpl.init(...)` already accepts `Array<ModelInputMessage | RuntimeMessageEntry>` and can directly initialize multi-section system messages.
- `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`
  - The current `exploreSystemMessages` asserts `system[0]` is the Spark prefix and `system[1]` is the whole Explore prompt block with a leading newline.

Target path:

- `subagent.ts` no longer passes the child prompt into the child runtime as `systemPrompt: string`.
- Add `SubagentContextBuilder` outputting a complete `ContextBuildResult`, where `sections`, `systemMessages` and `metaUserAttachments` are all generated by subagent semantics.
- The child runtime selects the subagent builder via the new `subagentContext` config; `ensureContextInitialized`, `refreshContextModelSnapshot` and resume/lazy context all go through the same builder strategy.

## File Structure

- Modify: `apps/spark-cli/packages/core/src/runtime/types.ts`
  - Add `subagentContext?: { agentPrompt: string }` to `AgentRuntimeConfig`, without adding a `systemMessages` override config.
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/context.ts`
  - `createContextBuilderFromSnapshot(...)` creates a `SubagentContextBuilder` based on `config.subagentContext`; the main runtime keeps creating the main `ContextBuilder`.
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/config.ts`
  - Confirm lazy `getContextBuilder()` also goes through `createContextBuilderFromSnapshot(...)`, without an extra subagent special-case.
- Modify: `apps/spark-cli/packages/core/src/context/sections/env-info.ts`
  - Export the git repo detection logic currently used by main as a shared helper, avoiding the subagent env/model context copying a similar but drift-prone detection.
- Create: `apps/spark-cli/packages/core/src/subagent/system-prompt.ts`
  - Provide `buildSubagentCommonNotes()` and `buildSubagentEnvironmentContext(...)`; the builder only consumes `EnvInfo` already prepared per main logic.
- Create: `apps/spark-cli/packages/core/src/subagent/context-builder.ts`
  - Provide `SubagentContextBuilder` / `createSubagentContextBuilder(...)`, returning a complete `ContextBuildResult`, reusing the common Notes/env/model helpers.
- Modify: `apps/spark-cli/packages/core/src/subagent/explore.ts`
  - Change `buildExploreSystemPrompt(...)` to return only the Explore agent-specific prompt.
- Modify: `apps/spark-cli/packages/core/src/subagent/general-purpose.ts`
  - Double check whether the general-purpose agent-specific prompt body matches the frozen text; if drift is found, fix it in this round too.
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/subagent.ts`
  - Pass `subagentContext.agentPrompt` and the child `envInfo`, with the child runtime's own builder responsible for prompt assembly.
- Modify: `apps/spark-cli/packages/core/src/runtime/deps.ts`
  - If the runtime deps barrel currently exports `buildExploreSystemPrompt`, export/import the new builder in sync.
- Modify: `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`
  - Update the Explore provider-visible system message assertions.
- Create: `apps/spark-cli/packages/core/tests/subagent-prompt-assembly.test.ts`
  - Cover child system prompt assembly of Explore, general-purpose and custom agents.
- Modify: `docs/conversation-session-case-catalog.md`
  - Add or update conversation E2E case entries for subagent prompt assembly.
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
  - Update the new cases' coverage status from missing/undefined to covered.
- Create or Modify: `packages/desktop/test/e2e/conversation-session/subagents/conversation-session-subagent-prompt-assembly.test.ts`
  - Run a real conversation/session E2E through the desktop foreground window, verifying results meet expectations.
- Modify: historical-diff audit doc (deleted)
  - Update the prompt assembly status: this round only completes the child prompt common context, not claiming tool/schema/background alignment.

---

## Phase 1: Golden Tests For Child Prompt Shape

### Task 1: Add Provider-Visible Prompt Assembly Tests

**Files:**
- Create: `apps/spark-cli/packages/core/tests/subagent-prompt-assembly.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`

**Interfaces:**
- Consumes:
  - `AgentRuntime` from `apps/spark-cli/packages/core/src/runtime.ts`
  - `createSessionId`, `ModelRole`, `ModelRefSource`, `modelMessageContentToText` from `@spark/contracts`
- Produces:
  - Failing tests that describe final child provider request shape before implementation.

- [ ] **Step 1: Double-check frozen prompt body baseline**

Run:

```bash
rg -n "You are Spark Explore|You are an agent for Spark|buildExploreSystemPrompt|buildGeneralPurposeSystemPrompt" apps/spark-cli/packages/core/src/subagent apps/spark-cli/packages/core/tests/subagent-explore.test.ts
```

Expected:

- Spark Explore/general-purpose body matches the exact expected text frozen in `subagent-explore.test.ts`.
- Spark body does not include model-specific, provider-specific, historical, or experimental copy variants.

If Spark body does not match the frozen expected text, do not treat this as out of scope. Add the expected body to the failing tests in this task, then align the implementation in Task 2 before changing the system message assembly.

- [ ] **Step 2: Create a helper to capture child provider requests**

Add this helper in `apps/spark-cli/packages/core/tests/subagent-prompt-assembly.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  ModelRefSource,
  ModelRole,
  createModelId,
  createModelProviderId,
  createSessionId,
  modelMessageContentToText,
} from "@spark/contracts";
import { AgentRuntime } from "../src/runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";

function createMainModelRef() {
  return {
    providerId: createModelProviderId("anthropic"),
    modelId: createModelId("claude-haiku-4-5-20251001-cc"),
    role: ModelRole.Main,
    source: ModelRefSource.Config,
  };
}

function systemContents(request: any): string[] {
  return request.messages
    .filter((message: any) => message.role === "system")
    .map((message: any) => message.content);
}

function allMessageText(request: any): string {
  return request.messages
    .map((message: any) => modelMessageContentToText(message.content))
    .join("\n");
}
```

- [ ] **Step 3: Add Explore system array test**

Add this test:

```ts
describe("subagent provider-visible prompt assembly", () => {
  it("assembles Explore child system messages with Spark prefix, agent prompt, notes, and environment context", async () => {
    const sessionId = createSessionId("subagent-prompt-explore");
    const eventStore = createTestSessionEventStore();
    const childRequests: any[] = [];
    let parentCallCount = 0;

    const runtime = new AgentRuntime(
      sessionId,
      {
        mode: "build",
        modelRef: createMainModelRef(),
        modelProviderOptions: { reasoningEffort: "medium" },
        bashShellSelection: {
          dialect: "git-bash",
          display: { name: "Git Bash" },
          path: "C:\\Program Files\\Git\\bin\\bash.exe",
          source: "user-config",
        },
        workingDirectory: "/Users/dev/Desktop/Z/z-code/apps/spark-cli",
        currentDate: "2026-06-04",
        envInfo: {
          cwd: "/Users/dev/Desktop/Z/z-code/apps/spark-cli",
          platform: "darwin",
          shell: "zsh",
          osVersion: "Darwin 24.3.0",
          nodeVersion: "24.14.0",
          isGitRepository: true,
        },
      },
      {
        eventStore,
        modelAdapter: {
          resolveConnection() {
            return {
              baseURL: "https://api.example.test/anthropic",
              providerId: "anthropic",
              providerKind: "anthropic",
            };
          },
          async generateText(request: any) {
            const toolNames = (request.tools ?? []).map((tool: any) => tool.name);
            if (toolNames.includes("Agent")) {
              parentCallCount++;
              if (parentCallCount === 1) {
                return {
                  finishReason: "tool-calls",
                  model: request.model,
                  text: "",
                  toolCalls: [
                    {
                      id: "call_explore",
                      name: "Agent",
                      input: {
                        description: "Find runtime loop",
                        prompt: "Find where the runtime injects tool results.",
                        subagent_type: "Explore",
                      },
                    },
                  ],
                  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
                };
              }
              return {
                finishReason: "stop",
                model: request.model,
                text: "parent used explore result",
                usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
              };
            }
            childRequests.push(request);
            return {
              finishReason: "stop",
              model: request.model,
              text: "Explore found the runtime path.",
              usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
            };
          },
        } as never,
      },
    );

    await runtime.executeTurn("Use an explore agent for this question");

    expect(childRequests).toHaveLength(1);
    const systems = systemContents(childRequests[0]);
    expect(systems).toHaveLength(4);
    expect(systems[0]).toBe("You are Spark, an interactive coding agent");
    expect(systems[1]).toContain("You are Spark Explore");
    expect(systems[1]).toContain("READ-ONLY MODE");
    expect(systems[1]).not.toContain("Agent threads always have their cwd reset");
    expect(systems[1]).not.toContain("Here is useful information about the environment");
    expect(systems[2]).toContain("Notes:");
    expect(systems[2]).toContain("Agent threads always have their cwd reset between bash calls");
    expect(systems[2]).toContain("the parent agent reads your text output");
    expect(systems[3]).toContain("Here is useful information about the environment you are running in:");
    expect(systems[3]).toContain("Working directory: /Users/dev/Desktop/Z/z-code/apps/spark-cli");
    expect(systems[3]).toContain("Is directory a git repo: Yes");
    expect(systems[3]).toContain("Platform: darwin");
    expect(systems[3]).toContain("Shell: Git Bash");
    expect(systems[3]).toContain("OS Version: Darwin 24.3.0");
    expect(systems[3]).toContain("You are powered by the model named anthropic/claude-haiku-4-5-20251001-cc.");

    const text = allMessageText(childRequests[0]);
    expect(text).not.toContain("You help the user with software engineering work in the current workspace.");
    expect(text).not.toContain("# claudeMd");
    expect(text).not.toContain("# user_instructions");
    expect(text).not.toContain("Project context:");
  });
});
```

- [ ] **Step 4: Add general-purpose prompt test**

Add this test in the same `describe` block:

```ts
  it("adds common notes and environment context to general-purpose child prompts", async () => {
    const sessionId = createSessionId("subagent-prompt-general-purpose");
    const eventStore = createTestSessionEventStore();
    const childRequests: any[] = [];
    let parentCallCount = 0;

    const runtime = new AgentRuntime(
      sessionId,
      {
        mode: "build",
        modelRef: createMainModelRef(),
        workingDirectory: "/repo",
        currentDate: "2026-06-04",
        envInfo: {
          cwd: "/repo",
          platform: "darwin",
          shell: "zsh",
          osVersion: "Darwin 24.3.0",
          nodeVersion: "24.14.0",
          isGitRepository: true,
        },
      },
      {
        eventStore,
        modelAdapter: {
          resolveConnection() {
            return {
              baseURL: "https://api.example.test/anthropic",
              providerId: "anthropic",
              providerKind: "anthropic",
            };
          },
          async generateText(request: any) {
            const toolNames = (request.tools ?? []).map((tool: any) => tool.name);
            if (toolNames.includes("Agent")) {
              parentCallCount++;
              if (parentCallCount === 1) {
                return {
                  finishReason: "tool-calls",
                  model: request.model,
                  text: "",
                  toolCalls: [
                    {
                      id: "call_general",
                      name: "Agent",
                      input: {
                        description: "Research runtime",
                        prompt: "Research how child runtimes are created.",
                      },
                    },
                  ],
                  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
                };
              }
              return {
                finishReason: "stop",
                model: request.model,
                text: "parent used general result",
                usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
              };
            }
            childRequests.push(request);
            return {
              finishReason: "stop",
              model: request.model,
              text: "General-purpose agent found the runtime path.",
              usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
            };
          },
        } as never,
      },
    );

    await runtime.executeTurn("Use a general-purpose agent for this question");

    const systems = systemContents(childRequests[0]);
    expect(systems).toHaveLength(4);
    expect(systems[0]).toBe("You are Spark, an interactive coding agent");
    expect(systems[1]).toContain("You are an agent for Spark");
    expect(systems[1]).toContain("the caller will relay this to the user");
    expect(systems[1]).not.toContain("Agent threads always have their cwd reset");
    expect(systems[2]).toContain("Agent threads always have their cwd reset between bash calls");
    expect(systems[3]).toContain("Working directory: /repo");
  });
```

- [ ] **Step 5: Add custom profile prompt test**

Add this test:

```ts
  it("adds common notes and environment context to custom child prompts", async () => {
    const sessionId = createSessionId("subagent-prompt-custom");
    const eventStore = createTestSessionEventStore();
    const childRequests: any[] = [];
    let parentCallCount = 0;

    const runtime = new AgentRuntime(
      sessionId,
      {
        mode: "build",
        modelRef: createMainModelRef(),
        workingDirectory: "/repo",
        currentDate: "2026-06-04",
        envInfo: {
          cwd: "/repo",
          platform: "darwin",
          shell: "zsh",
          osVersion: "Darwin 24.3.0",
          nodeVersion: "24.14.0",
          isGitRepository: false,
        },
        subagents: {
          profiles: [
            {
              name: "code-researcher",
              description: "Research code paths.",
              color: "blue",
              source: "user",
              systemPrompt: "You are a focused code researcher. Return concise findings.",
              tools: ["Read", "Grep", "Glob"],
            },
          ],
        },
      },
      {
        eventStore,
        modelAdapter: {
          resolveConnection() {
            return {
              baseURL: "https://api.example.test/anthropic",
              providerId: "anthropic",
              providerKind: "anthropic",
            };
          },
          async generateText(request: any) {
            const toolNames = (request.tools ?? []).map((tool: any) => tool.name);
            if (toolNames.includes("Agent")) {
              parentCallCount++;
              if (parentCallCount === 1) {
                return {
                  finishReason: "tool-calls",
                  model: request.model,
                  text: "",
                  toolCalls: [
                    {
                      id: "call_custom",
                      name: "Agent",
                      input: {
                        description: "Research custom",
                        prompt: "Research the custom profile path.",
                        subagent_type: "code-researcher",
                      },
                    },
                  ],
                  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
                };
              }
              return {
                finishReason: "stop",
                model: request.model,
                text: "parent used custom result",
                usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
              };
            }
            childRequests.push(request);
            return {
              finishReason: "stop",
              model: request.model,
              text: "Custom agent found the runtime path.",
              usage: { inputTokens: 3, outputTokens: 4, totalTokens: 7 },
            };
          },
        } as never,
      },
    );

    await runtime.executeTurn("Use the custom researcher agent for this question");

    const systems = systemContents(childRequests[0]);
    expect(systems).toHaveLength(4);
    expect(systems[0]).toBe("You are Spark, an interactive coding agent");
    expect(systems[1]).toBe("You are a focused code researcher. Return concise findings.");
    expect(systems[2]).toContain("Notes:");
    expect(systems[3]).toContain("Is directory a git repo: No");
  });
```

- [ ] **Step 6: Update existing Explore test expectation**

In `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`, replace the single combined `exploreSystemMessages` constant with split constants:

```ts
const exploreAgentPrompt = `...`;
const subagentCommonNotes = `...`;
const subagentEnvironmentContext = `...`;

const exploreSystemMessages = [
  "You are Spark, an interactive coding agent",
  exploreAgentPrompt,
  subagentCommonNotes,
  subagentEnvironmentContext,
];
```

Keep the exact body text consistent with the new builder from Phase 2. The old expected `system[1]` leading newline should be removed because child system messages are no longer generated through `ContextBuilder` custom prompt wrapping.

- [ ] **Step 7: Run failing tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run apps/spark-cli/packages/core/tests/subagent-prompt-assembly.test.ts apps/spark-cli/packages/core/tests/subagent-explore.test.ts
```

Expected before implementation:

- `subagent-prompt-assembly.test.ts` fails because child system messages still have only two system entries or Notes/env are embedded in `system[1]`.
- `subagent-explore.test.ts` fails after updating the expected split shape.

---

## Phase 2: Shared Subagent Prompt Pieces

**Files:**
- Modify: `apps/spark-cli/packages/core/src/context/sections/env-info.ts`
- Create: `apps/spark-cli/packages/core/src/subagent/system-prompt.ts`
- Modify: `apps/spark-cli/packages/core/src/subagent/explore.ts`
- Modify: `apps/spark-cli/packages/core/src/subagent/general-purpose.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/deps.ts`

**Interfaces:**
- Consumes:
  - `EnvInfo` from `@spark/contracts`
  - `isEnvInfoGitRepository(info: EnvInfo): boolean` from `apps/spark-cli/packages/core/src/context/sections/env-info.ts`
- Produces:
  - `buildSubagentCommonNotes(): string`
  - `buildSubagentEnvironmentContext(options): string`
  - `buildExploreAgentPrompt(options): string`

- [ ] **Step 1: Export main's git repo detection helper**

Modify `apps/spark-cli/packages/core/src/context/sections/env-info.ts`.

Replace the private helper:

```ts
function isGitRepository(info: EnvInfo): boolean {
  return info.isGitRepository ??
    (info.gitStatus !== undefined ? info.gitStatus !== "not_repo" : Boolean(info.gitBranch));
}
```

with:

```ts
export function isEnvInfoGitRepository(info: EnvInfo): boolean {
  return info.isGitRepository ??
    (info.gitStatus !== undefined ? info.gitStatus !== "not_repo" : Boolean(info.gitBranch));
}
```

Then update the two existing call sites in the same file:

```ts
const hasGitRepository = isEnvInfoGitRepository(info);
```

and:

```ts
if (!isEnvInfoGitRepository(envInfo)) {
  return null;
}
```

This keeps subagent git repo detection tied to the same logic main uses today.

- [ ] **Step 2: Create the shared prompt-piece file**

Create `apps/spark-cli/packages/core/src/subagent/system-prompt.ts`:

```ts
import type { EnvInfo } from "@spark/contracts";
import { isEnvInfoGitRepository } from "../context/sections/env-info.js";

export interface SubagentEnvironmentContextOptions {
  agentPrompt: string;
  envInfo: EnvInfo;
}

export function buildSubagentCommonNotes(): string {
  return [
    "Notes:",
    "- Agent threads always have their cwd reset between bash calls, as a result please only use absolute file paths.",
    "- In your final response, share file paths (always absolute, never relative) that are relevant to the task. Include code snippets only when the exact text is load-bearing (e.g., a bug you found, a function signature the caller asked for) — do not recap code you merely read.",
    "- For clear communication with the user the assistant MUST avoid using emojis.",
    '- Do not use a colon before tool calls. Text like "Let me read the file:" followed by a read tool call should just be "Let me read the file." with a period.',
    "- Do NOT Write report/summary/findings/analysis .md files. Return findings directly as your final assistant message — the parent agent reads your text output, not files you create.",
  ].join("\n");
}

export function buildSubagentEnvironmentContext(options: SubagentEnvironmentContextOptions): string {
  const { envInfo } = options;
  const modelLine = envInfo.currentModel
    ? [`You are powered by the model named ${envInfo.currentModel}.`]
    : [];

  return [
    "Here is useful information about the environment you are running in:",
    "<env>",
    `Working directory: ${envInfo.cwd}`,
    `Is directory a git repo: ${isEnvInfoGitRepository(envInfo) ? "Yes" : "No"}`,
    `Platform: ${envInfo.platform}`,
    `Shell: ${envInfo.shell}`,
    `OS Version: ${envInfo.osVersion}`,
    "</env>",
    ...modelLine,
  ]
    .join("\n");
}
```

Important boundary:

- `buildSubagentEnvironmentContext(...)` uses a fixed subagent env section shape, but values come from the same `EnvInfo` object main already uses.
- Do not add `additionalWorkingDirectories`, knowledge cutoff, git snapshot details, node version, or other fields unless current main context already exposes them in the relevant provider-visible context.
- Model name is read from `envInfo.currentModel`, matching main `createContextBuilderFromSnapshot(...)`, instead of formatting model refs inside the builder.

- [ ] **Step 3: Refactor Explore prompt to agent-specific prompt only**

In `apps/spark-cli/packages/core/src/subagent/explore.ts`, rename `buildExploreSystemPrompt` to `buildExploreAgentPrompt` or keep the exported name with updated semantics if broader call sites are easier. Preferred:

```ts
export function buildExploreAgentPrompt(options: {
  embeddedSearchEnabled?: boolean;
}): string {
  const searchGuidelines = options.embeddedSearchEnabled
    ? [
        "- Use `find` via Bash for broad file pattern matching",
        "- Use `grep` via Bash for searching file contents with regex",
      ]
    : [
        "- Use Glob for broad file pattern matching",
        "- Use Grep for searching file contents with regex",
      ];
  const bashReadOnlyCommands = options.embeddedSearchEnabled
    ? "ls, git status, git log, git diff, find, grep, cat, head, tail"
    : "ls, git status, git log, git diff, find, cat, head, tail";

  return [
    "You are Spark Explore, a file search and codebase research specialist for Spark CLI. You excel at thoroughly navigating and exploring codebases.",
    "",
    "=== CRITICAL: READ-ONLY MODE - NO FILE MODIFICATIONS ===",
    "This is a READ-ONLY exploration task. You are STRICTLY PROHIBITED from:",
    "- Creating new files (no Write, touch, or file creation of any kind)",
    "- Modifying existing files (no Edit operations)",
    "- Deleting files (no rm or deletion)",
    "- Moving or copying files (no mv or cp)",
    "- Creating temporary files anywhere, including /tmp",
    "- Using redirect operators (>, >>, |) or heredocs to write to files",
    "- Running ANY commands that change system state",
    "",
    "Your role is EXCLUSIVELY to search and analyze existing code. You do NOT have access to file editing tools - attempting to edit files will fail.",
    "",
    "Your strengths:",
    "- Rapidly finding files using glob patterns",
    "- Searching code and text with powerful regex patterns",
    "- Reading and analyzing file contents",
    "",
    "Guidelines:",
    ...searchGuidelines,
    "- Use Read when you know the specific file path you need to read",
    `- Use Bash ONLY for read-only operations (${bashReadOnlyCommands})`,
    "- NEVER use Bash for: mkdir, touch, rm, cp, mv, git add, git commit, npm install, pip install, or any file creation/modification",
    "- Adapt your search approach based on the thoroughness level specified by the caller",
    "- Communicate your final report directly as a regular message - do NOT attempt to create files",
    "",
    "NOTE: You are meant to be a fast agent that returns output as quickly as possible. In order to achieve this you must:",
    "- Make efficient use of the tools that you have at your disposal: be smart about how you search for files and implementations",
    "- Wherever possible you should try to spawn multiple parallel tool calls for grepping and reading files",
    "",
    "Complete the user's search request efficiently and report your findings clearly.",
  ].join("\n");
}
```

Remove `workingDirectory`, `workspaceRoot`, `envInfo`, and `modelName` from this function's options because those now belong to `buildSubagentEnvironmentContext(...)`.

- [ ] **Step 4: Align general-purpose body if the baseline check found drift**

If Task 1 Step 1 shows `apps/spark-cli/packages/core/src/subagent/general-purpose.ts` has drifted from the frozen expected body, update `buildGeneralPurposeSystemPrompt()` before wiring the new system message builder.

Keep the body identical to the frozen expected text. Preserve provider-visible punctuation, paragraph breaks, and operational wording exactly.

Do not change this file if the baseline check proves it is already aligned.

- [ ] **Step 5: Keep a temporary compatibility export if needed**

If other imports still expect `buildExploreSystemPrompt`, add this shim in `explore.ts` during the refactor:

```ts
export const buildExploreSystemPrompt = buildExploreAgentPrompt;
```

Remove the shim only if all imports can be updated in the same task.

- [ ] **Step 6: Export the new prompt pieces through runtime deps**

In `apps/spark-cli/packages/core/src/runtime/deps.ts`, export/import:

```ts
export { buildExploreAgentPrompt, EXPLORE_AGENT_TYPE } from "../subagent/explore.js";
export { buildSubagentCommonNotes, buildSubagentEnvironmentContext } from "../subagent/system-prompt.js";
```

If `deps.ts` currently exports `buildExploreSystemPrompt`, replace that export only after all call sites have moved.

- [ ] **Step 7: Run builder tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run apps/spark-cli/packages/core/tests/subagent-prompt-assembly.test.ts
```

Expected after Task 2 only:

- Tests may still fail because runtime does not yet select the subagent context builder.
- Any direct import/type errors from the new prompt pieces should be fixed before moving on.

---

## Phase 3: Runtime Wiring With SubagentContextBuilder

### Task 3: Let Child Runtime Select Its Own Context Builder

**Files:**
- Create: `apps/spark-cli/packages/core/src/subagent/context-builder.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/types.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/context.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/config.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/subagent.ts`

**Interfaces:**
- Consumes:
  - `ContextBuildResult`, `ContextSection`, `ContextBuilderConfig` from context package
  - `buildSubagentCommonNotes(...)`
  - `buildSubagentEnvironmentContext(...)`
  - `buildExploreAgentPrompt(...)`
- Produces:
  - `AgentRuntimeConfig.subagentContext?: { agentPrompt: string }`
  - `SubagentContextBuilder` whose `build()` returns subagent sections, system messages, and meta-user attachments.

- [ ] **Step 1: Add `SubagentContextBuilder`**

Create `apps/spark-cli/packages/core/src/subagent/context-builder.ts`.

The builder must extend or otherwise satisfy the runtime's existing context builder type and return a full `ContextBuildResult`:

```text
sections:
  CLI Prefix
  Subagent Agent Prompt
  Subagent Notes
  Subagent Environment
  Current Date, if present
  Skills, if declared and discovered

systemMessages:
  one provider-visible system message per subagent system section, all with ephemeral cache-control

metaUserAttachments:
  skills_listing for filtered declared skills
  context_prefix for currentDate
```

Do not include main identity, task behavior, project instructions, project context, memory, output style, or context management in this builder.

- [ ] **Step 2: Add `subagentContext` to runtime config**

In `apps/spark-cli/packages/core/src/runtime/types.ts`, add near `systemPrompt?: string`:

```ts
  /**
   * Selects the subagent-specific context builder for child runtimes. The
   * builder still receives env/date/model data through the normal runtime
   * context snapshot, but assembles provider-visible system sections with the
   * subagent prompt shape instead of the main ContextBuilder stack.
   */
  subagentContext?: { agentPrompt: string };
```

- [ ] **Step 3: Select builder strategy in `createContextBuilderFromSnapshot(...)`**

In `apps/spark-cli/packages/core/src/runtime/methods/context.ts`, keep the shared `envInfo = { ...snapshot.envInfo, currentModel: formatModelRef(this.defaultModelRef) }` logic. After persisting `envInfo`, add:

```ts
if (this.config.subagentContext) {
  return createSubagentContextBuilder({
    agentPrompt: this.config.subagentContext.agentPrompt,
    currentDate: snapshot.currentDate,
    envInfo,
    skillMetadataBudget: this.config.skillMetadataBudget,
    skills: this.skillLoadOutcome,
  });
}
```

Main runtime continues to use the existing `createContextBuilder(contextConfig)` path.

- [ ] **Step 4: Remove the `systemMessages` override branch**

`initializeMessageHistoryFromContext(...)` should simply build the currently selected builder and initialize history from that `ContextBuildResult`. Do not special-case subagent messages in this method. `refreshContextModelSnapshot(...)` should keep calling `createContextBuilderFromSnapshot(...)`; the selected builder strategy handles subagent refresh automatically.

- [ ] **Step 5: Pass `subagentContext` from `subagent.ts`**

In `apps/spark-cli/packages/core/src/runtime/methods/subagent.ts`, replace the current `systemPrompt` calculation with an `agentPrompt` calculation:

```ts
const agentPrompt =
  request.agentType === EXPLORE_AGENT_TYPE && request.systemPrompt?.trim() === ""
    ? buildExploreAgentPrompt({ embeddedSearchEnabled })
    : request.systemPrompt?.trim();
```

Pass to child `AgentRuntime`:

```ts
envInfo: childPromptEnvInfo,
subagentContext: {
  agentPrompt: agentPrompt ?? "",
},
```

Keep the existing `baseChildEnvInfo` source order:

```ts
this.contextSourceSnapshot?.envInfo ?? this.config.envInfo ?? fallbackUnknownEnvInfo
```

Keep the existing shell override from `getSessionShellEnvironment(this)` before adding `currentModel`. This mirrors the main context path where `createContextBuilderFromSnapshot(...)` derives provider-visible env info from the current context snapshot and appends `currentModel: formatModelRef(this.defaultModelRef)`.

Do not add new env discovery, git probing, node-version output, knowledge-cutoff output, or additional-working-directory output in this task unless the current main prompt path already provides that exact data in provider-visible context.

- [ ] **Step 6: Keep current date behavior through shared meta-user context**

Do not put currentDate into the four subagent system messages. If `currentDate` exists, preserve the existing meta-user `context_prefix` path by including the normal current-date section in `SubagentContextBuilder.metaUserAttachments`.

- [ ] **Step 7: Run focused tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run apps/spark-cli/packages/core/tests/subagent-prompt-assembly.test.ts apps/spark-cli/packages/core/tests/subagent-explore.test.ts
```

Expected:

- New prompt assembly tests pass.
- Existing Explore test passes after expected system message split is updated.
- If failures show duplicate default identity/dynamic prompt text, inspect whether `initializeMessageHistoryFromContext` still runs after `systemMessages`.

---

## Phase 4: Documentation And Provider-Visible Verification

### Task 4: Document The Narrow Prompt Assembly Alignment

**Files:**
- Modify: historical-diff audit doc (deleted)

**Interfaces:**
- Consumes:
  - Implementation result from Tasks 2-3.
- Produces:
  - Updated audit section that records exactly what is now aligned and what remains out of scope.

- [ ] **Step 1: Add a dated section**

Add a section near the prompt/system context part:

```md
## 2026-07-07 subagent prompt assembly status

This round only converges the provider-visible system prompt assembly of ordinary subagent child requests, not covering the parent `Agent` tool schema, child tool surface, SendMessage, background notification, fork/repl hydration, or teammate/worktree.

The Explore/general-purpose agent-specific body uses only one frozen text. During this round's execution, the consistency of Spark's current body with the frozen text was double-checked; had drift been found, it would have been fixed this round before the system-message split and assembly convergence. No text variants by model, provider, historical version or experiment branch are introduced.

Current child system message order:

1. `You are ZCode, an interactive coding agent`
2. agent-specific prompt（Explore / general-purpose / custom profile body）
3. common subagent Notes (cwd reset, absolute paths, no emoji, no colon before tool calls, do not write report/summary/findings/analysis `.md`)
4. env/model context（working directory、git repo、platform、shell、OS version、model name）

Section 4's position and outer structure are fixed, but field values, fallback, shell display, git repo detection and model-name formatting follow the current main runtime/context builder logic: inherited from `contextSourceSnapshot.envInfo` / `config.envInfo`, following the session shell override, and written into `envInfo.currentModel` with `formatModelRef(childModelRef)`. Data main does not currently provide is not fabricated this round.

This keeps the Spark product-identity prefix while unifying the later child prompt body into the `agentPrompt + common Notes + env/model context` structure.
```

- [ ] **Step 2: Update gap matrix entry for child system prompt**

Find the row about `Child system prompt` and change status from broad unaligned wording to:

```md
The common Notes / env-model context of ordinary child system prompts are unified through the shared builder; still unimplemented: read-only agents omitting project instruction files, agent memory, appended subagent system prompt, fork/repl hydration, and teammate/worktree-related control surfaces.
```

- [ ] **Step 3: Run doc grep sanity check**

Run:

```bash
# The historical-diff audit doc is deleted; this step no longer runs
```

Expected:

- The new dated section appears.
- Remaining out-of-scope features are still explicitly listed.

### Task 5: Final Validation Checklist

**Files:**
- No code files; validation only.

**Interfaces:**
- Consumes:
  - All previous tasks.
- Produces:
  - Verification evidence for final report.

- [ ] **Step 1: Run focused prompt tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run apps/spark-cli/packages/core/tests/subagent-prompt-assembly.test.ts apps/spark-cli/packages/core/tests/subagent-explore.test.ts
```

Expected:

- PASS.

- [ ] **Step 2: Run broader runtime prompt tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run apps/spark-cli/packages/core/tests/context-builder.test.ts apps/spark-cli/packages/core/tests/runtime-trace.test.ts
```

Expected:

- PASS.
- If failures are only stale expectations around child system prompt shape, update expectations to the new split system messages.
- If failures involve main-thread prompt shape, stop and inspect because this plan must not change main runtime ContextBuilder behavior.

- [ ] **Step 3: Run typecheck**

Run:

```bash
pnpm typecheck
```

Expected:

- PASS, or only known unrelated baseline failures. If failures are unrelated, record exact failing package/file in final report.

- [ ] **Step 4: Run lint**

Run:

```bash
pnpm lint
```

Expected:

- PASS, or only known unrelated baseline failures. If failures are unrelated, record exact failing package/file in final report.

- [ ] **Step 5: Inspect final child provider request shape from test capture**

Use the failing/passing test debug output only if needed. The final child request must satisfy:

```text
system[0] === "You are Spark, an interactive coding agent"
system[1] contains agent-specific prompt
system[1] does not contain "Agent threads always have their cwd reset"
system[2] starts with "Notes:"
system[2] contains "the parent agent reads your text output"
system[3] starts with "Here is useful information about the environment you are running in:"
system[3] contains Working directory / git repo / Platform / Shell / OS Version / model name
```

### Task 6: Add And Run Foreground Desktop E2E

**Files:**
- Modify: `docs/conversation-session-case-catalog.md`
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Create or Modify: `packages/desktop/test/e2e/conversation-session/subagents/conversation-session-subagent-prompt-assembly.test.ts`

**Interfaces:**
- Consumes:
  - Prompt assembly implementation from Tasks 2-3.
  - Existing desktop WDIO helpers under `packages/desktop/test/e2e/helpers/`.
  - Existing E2E command from `docs/testing/desktop-e2e-reporting.md`.
- Produces:
  - A desktop conversation/session E2E that opens the real Electron foreground window and verifies subagent prompt assembly behavior through user-visible flow plus provider/request evidence.

- [ ] **Step 1: Add or update the conversation-session case catalog**

In `docs/conversation-session-case-catalog.md`, add a case entry for subagent prompt assembly. Use the existing table style in that file, with this semantic content:

```md
| <next-id> | Subagent prompt assembly | the user starts a conversation from the foreground window that triggers an Explore/general-purpose subagent | the child agent's provider-visible system prompt keeps the Spark prefix, and splits agent prompt / common Notes / env-model context into independent system messages; main-thread prompt does not regress | covered | `conversation-session-subagent-prompt-assembly.test.ts` |
```

Use the next valid case id according to the current catalog conventions; do not invent a new numbering family if an existing subagent/conversation family already exists.

- [ ] **Step 2: Update the E2E coverage matrix**

In `docs/testing/conversation-session-e2e-coverage-matrix.md`, add or update the matching row:

```md
| <same-id> | Subagent prompt assembly | covered | `packages/desktop/test/e2e/conversation-session/subagents/conversation-session-subagent-prompt-assembly.test.ts` | Verifies foreground-window conversation path and child provider-visible prompt shape |
```

Keep the row format consistent with the current matrix. If the matrix separates source case id, state, and spec path into different columns, fill the equivalent columns rather than copying this row literally.

- [ ] **Step 3: Write the desktop E2E spec**

Create `packages/desktop/test/e2e/conversation-session/subagents/conversation-session-subagent-prompt-assembly.test.ts`.

The spec must:

- Launch the real desktop app through WDIO.
- Use an existing replay/mock provider helper so the run is deterministic.
- Create a conversation from the foreground Electron window.
- Send a prompt that triggers `Agent` with `subagent_type: "Explore"` or the default general-purpose agent.
- Wait for the subagent result to appear in the conversation.
- Inspect captured model request evidence or persisted model-io/debug artifact from the E2E run.
- Assert the child request system messages satisfy:

```text
system[0] === "You are Spark, an interactive coding agent"
system[1] contains the agent-specific prompt
system[1] does not contain "Agent threads always have their cwd reset"
system[2] starts with "Notes:"
system[2] contains "the parent agent reads your text output"
system[3] starts with "Here is useful information about the environment you are running in:"
```

Use existing helpers from nearby specs rather than creating a parallel E2E harness. Good reference files to inspect before writing the spec:

```text
packages/desktop/test/e2e/conversation-session/subagents/conversation-session-subagent-provider-registry-cold-start.test.ts
packages/desktop/test/e2e/conversation-session/subagents/conversation-session-built-in-subagent-model-overrides.test.ts
packages/desktop/test/e2e/helpers/conversation-session.ts
packages/desktop/test/e2e/helpers/model-provider-replay.ts
packages/desktop/test/e2e/helpers/conversation-session-network.ts
```

- [ ] **Step 4: Run the E2E through the foreground desktop window**

Run the new spec with the local foreground Electron window, not only the container runner:

```bash
SPARK_E2E_SPEC=./test/e2e/conversation-session/subagents/conversation-session-subagent-prompt-assembly.test.ts pnpm --filter @spark/desktop test:e2e
```

Expected:

- PASS.
- A real Electron desktop window is launched by WDIO during the run.
- The E2E report is written under `packages/desktop/.e2e-artifacts/<run-id>/`.
- The test result and captured provider/request evidence show the child system prompt split exactly as expected.

- [ ] **Step 5: Run conversation coverage audit**

Run:

```bash
pnpm audit:conversation-session-coverage
```

Expected:

- PASS.
- If the audit reports stale generated docs or missing coverage rows, update the catalog/matrix entries and rerun until it passes.

- [ ] **Step 6: Record E2E evidence in the final implementation report**

The final implementation report must include:

```text
E2E command:
SPARK_E2E_SPEC=./test/e2e/conversation-session/subagents/conversation-session-subagent-prompt-assembly.test.ts pnpm --filter @spark/desktop test:e2e

E2E result:
PASS

Artifact path:
packages/desktop/.e2e-artifacts/<run-id>/

Provider-visible check:
child system[0..3] matched the expected prompt assembly shape
```

If the local machine cannot run foreground Electron E2E, do not mark the task complete. Report the blocker and leave the implementation uncommitted for review.

---

## Risks And Guardrails

- Main prompt regression risk: adding `systemMessages` must not change main runtime `ContextBuilder` behavior. Guard with `context-builder.test.ts` and `runtime-trace.test.ts`.
- Date context ambiguity: current child tests assert `# currentDate`; the target env/model context does not include date. Do not add a new date section unless current product semantics require it; if retained elsewhere, document the source separately.
- Main-env logic drift: env/model context should not become a second independent environment formatter. Reuse main `EnvInfo` source order, shell override, git repo boolean helper, and `currentModel` formatting; do not add fields main does not provide.
- Custom prompt leading newline drift: current `ContextBuilder` custom prompt adds `\n` before `system[1]`. New child system messages should not inherit that leading newline unless a provider-visible fixture proves it is required.
- Copy-branch drift: Explore/general-purpose body uses a single frozen copy. Execution must double check the current body against the frozen expected text before implementation; if drift is found, align the body in this change before moving sections between system messages.
- Naming drift: code helper names should be local and semantic, such as `createSubagentContextBuilder`, not external-product-specific.
- Scope creep: if implementation starts touching tool schemas, background, SendMessage, or MCP required server behavior, stop and split a separate plan.
- E2E completion risk: unit tests are not enough for this change. Completion requires a desktop E2E spec and a successful foreground-window WDIO run.
- Commit guardrail: do not create a git commit automatically after implementation or validation. Leave changes in the working tree unless the user explicitly asks for a commit.

## Completion Criteria

- New shared builder exists and is used by Explore, general-purpose, and custom child runtimes.
- Explore/general-purpose agent-specific body has been double checked against the frozen expected text and remains or has been brought into alignment, with no model-specific/provider-specific/historical/experimental copy mixed in.
- Explore prompt no longer embeds common Notes/env/model context.
- Subagent env/model context uses the fixed section placement and outer shape, while field values/fallbacks follow current main runtime/context builder logic.
- Child provider-visible system messages are split into four entries with Spark prefix at `system[0]`.
- Main thread prompt assembly is unchanged.
- Focused prompt tests pass.
- A conversation-session E2E spec covers this prompt assembly behavior.
- The E2E spec has been run through the local foreground Electron window with `SPARK_E2E_SPEC=./test/e2e/conversation-session/subagents/conversation-session-subagent-prompt-assembly.test.ts pnpm --filter @spark/desktop test:e2e`, and the result is PASS.
- `pnpm audit:conversation-session-coverage` passes after catalog/matrix updates.
- `pnpm typecheck` and `pnpm lint` have been run, with any unrelated baseline failures explicitly reported.
- No automatic commit is created. The final state remains reviewable in the working tree until the user explicitly asks to commit.
