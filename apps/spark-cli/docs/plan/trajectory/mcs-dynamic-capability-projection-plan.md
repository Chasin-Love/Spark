# Dynamic Mid-conversation System Projection Implementation Plan

> **Execution constraint:** When implementing this plan, proceed by Phase. After each Phase is complete, you must first run the unit tests, do a code review, and produce prompt-trajectory/provider-visible evidence, then wait for user confirmation before entering the next Phase. Unless the user explicitly asks, do not commit automatically.

**Goal:** Based on the current model/provider capability, dynamically decide whether a runtime system-reminder attachment is finally projected as a mid-conversation `role: "system"`, or as a legacy `role: "user"` + `<system-reminder>` wrapper.

**Core architecture:** All reminder producers keep producing source-aware runtime attachment entries, with no fork at the producer. Add a general capability resolver that builds the full decision context from the current `ModelRef` and the resolved `ModelConnectionInfo`, then returns a `useMidConversationSystem` boolean. The final provider request builder only consumes this boolean; if MCS is off, it restores the legacy user system-reminder shape, and restores the legacy attachment-like reminder bubble-up ordering.

**Tech stack:** TypeScript, Vitest, `@spark/contracts`, `@spark/core`, prompt-trajectory, model-io trajectory converter.

## Global constraints

- By default, no static/user config switch is added; when no CLI override is passed explicitly, whether MCS is enabled must be computed dynamically from the runtime provider/model environment.
- The CLI may set a runtime override through the single-run parameter `--force-mcs` on the `--prompt`, `--target` or `tui` runtime paths; other commands must report an error, to avoid the user mistakenly thinking that non-runtime prompt commands such as `app-server` / `doctor` / `plugins` inherit this switch. This override only skips the fast-supported model / baseURL host gate, and does not skip `providerKind === "anthropic"`, the connection resolve, or the source/position projection constraints; a non-Anthropic provider must still turn MCS off, to avoid projecting an incompatible provider request into a mid-history `role: "system"`.
- The capability judgment function must receive the full context, not only `baseURL` and `providerKind`. Later it must be able to read the current model name, provider id, provider type, provider URL, role, source, variant, request source and other information inside the same function.
- Enable condition: the resolved connection's `providerKind` must first be `anthropic`; on that premise, if the current model name hits the fast-supported model lookup (currently only covering the `claude-opus-4-8` boundary-complete fragment of Opus 4.8), MCS is enabled directly; other Anthropic models, including case variants such as `glm-5.2` / `GLM-5.2`, still require the `baseURL` to hit the MCS allowlist. Here the fast-supported model does not depend on the baseURL, and is judged only from the model name string.
- This plan does not add or modify any provider header / Anthropic beta header.
- No producer fork: `skills_listing`, `todo_reminder`, `output_style`, `prompt_attachment` and so on still only produce source-aware attachment entries.
- The capability helper may receive the full `ModelConnectionInfo`, but it may contain sensitive fields such as `apiKey` and `headers`; logging, snapshotting or persisting these sensitive fields is forbidden, and the decision context returned to the caller must remove `apiKey` / `headers`.
- When MCS is off, MCS-capable attachments must be rendered as legacy `role: "user"` + `<system-reminder>`, and take part in the legacy attachment-like bubble-up ordering.
- The request-level `context_prefix`, real user input, tool-result warnings and the goal verification auxiliary prompt do not enter MCS.
- The acceptance surface only looks at the provider-visible request body finally sent to the model provider.

## Current code facts

- The provider-visible projection boundary is `buildProviderRequestMessages(...)` in `apps/spark-cli/packages/core/src/runtime/helpers/provider-request-messages.ts`.
- The current implementation calls `projectMidConversationSystemEntries(...)` by default, with no provider capability input.
- The static source classification is in `apps/spark-cli/packages/core/src/system-reminder/source.ts`, and the entry is `isMidConversationSystemSource(...)`.
- The legacy render logic already exists: a runtime attachment entry not consumed by the MCS projector becomes `role: "user"` + `wrapSystemReminderForSource(...)` through `renderProjectedEntryToModelMessage(...)`.
- The current attachment reorder excludes MCS-capable sources, because `isAttachmentLikeUserEntry(...)` returns false for `isMidConversationSystemSource(source)`.
- WebSearch already has a dynamic provider/baseURL capability pattern that can serve as a reference:
  - `apps/spark-cli/packages/core/src/tool/handlers/websearch-support.ts`
  - `apps/spark-cli/packages/contracts/src/tools/websearch.ts`
  - The runtime side obtains the resolved connection through `modelConnectionPort.resolveConnection(this.defaultModelRef)`.

## Target behavior

### MCS on

Given the runtime entries:

```text
user "Summarize this"
attachment prompt_attachment "Called the Read tool..."
assistant ...
attachment todo_reminder "The TodoWrite tool hasn't..."
```

The final provider-visible messages should keep the MCS shape:

```json
[
  { "role": "user", "content": "Summarize this" },
  { "role": "system", "content": "Called the Read tool..." },
  { "role": "assistant", "content": "..." },
  { "role": "system", "content": "The TodoWrite tool hasn't..." }
]
```

### MCS off

The same set of runtime entries should be downgraded to legacy user system-reminder messages; if an attachment-like reminder was originally after the real user query, it needs to bubble before the real user query:

```json
[
  {
    "role": "user",
    "content": "<system-reminder>\nCalled the Read tool...\n</system-reminder>"
  },
  { "role": "user", "content": "Summarize this" },
  { "role": "assistant", "content": "..." },
  {
    "role": "user",
    "content": "<system-reminder>\nThe TodoWrite tool hasn't...\n</system-reminder>"
  }
]
```

After the assistant/tool-result boundary, the concrete position continues to follow the bubble-stop rules of the existing `reorderAttachmentLikeEntries(...)`.

## File responsibilities

| File                                                                                    | Responsibility                                                                  |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `apps/spark-cli/packages/contracts/src/model/mid-conversation-system.ts`                | Pure functions for the MCS baseURL allowlist and fast-supported model lookup.   |
| `apps/spark-cli/packages/contracts/src/model/index.ts`                                  | Export the MCS baseURL / fast-supported model helpers.                          |
| `apps/spark-cli/packages/contracts/tests/mid-conversation-system.test.ts`               | Cover the parsing of allowlisted / denied baseURLs and the fast-supported model judgment. |
| `apps/spark-cli/packages/core/src/runtime/helpers/mid-conversation-system.ts`           | Build the full MCS capability context, and return the capability decision.      |
| `apps/spark-cli/packages/core/src/runtime/helpers/provider-request-messages.ts`         | Consume `useMidConversationSystem`, and switch the MCS projection and legacy reorder. |
| `apps/spark-cli/packages/core/src/runtime/helpers/runtime-provider-request-messages.ts` | Runtime wrapper layer: resolve the capability, then call the provider request builder. |
| `apps/spark-cli/packages/cli/src/run.ts`                                               | Parse and validate `--force-mcs`, allowed only on the `--prompt` / `--target` / `tui` runtime paths. |
| `apps/spark-cli/packages/cli/src/prompt-command.ts`                                    | The headless prompt runtimeConfig writes the MCS force override.                |
| `apps/spark-cli/packages/cli/src/tui-command.ts` / `tui-prompt-handler.ts`             | The TUI runtimeConfig writes the MCS force override.                            |
| `apps/spark-cli/packages/core/src/runtime/methods/turn-loop.ts`                         | The main turn request uses the runtime wrapper.                                 |
| `apps/spark-cli/packages/core/src/runtime/methods/compact.ts`                           | Compact sizing uses the runtime wrapper.                                        |
| `apps/spark-cli/packages/core/src/runtime/methods/compact-active.ts`                    | Compact summary/token accounting uses the same capability decision.             |
| `apps/spark-cli/packages/core/src/runtime/methods/compact-active-helpers.ts`            | The compact summary request builder receives `useMidConversationSystem`.        |
| `apps/spark-cli/packages/core/src/runtime/helpers/compact.ts`                           | Runtime-entry token estimation / microcompact receives `useMidConversationSystem`. |
| `apps/spark-cli/packages/core/src/runtime/methods/target-completion-verification.ts`    | The target verification request uses the runtime wrapper.                       |
| `apps/spark-cli/packages/core/tests/provider-request-messages.test.ts`                  | Cover the MCS on/off projection shape.                                          |
| `apps/spark-cli/packages/core/tests/runtime-mcs-capability.test.ts`                     | Cover the capability judgment with the full model/provider context.             |
| `apps/spark-cli/tools/prompt-trajectory/testcases/`                                     | E2E fixture, used to verify the provider-visible shape.                         |

## Phase 0: Baseline confirmation

**Goal:** Before implementation, confirm the current code path and the test baseline.

**User confirmation point:** After completion, pause and wait for user confirmation before entering Phase 1.

### Checklist

- [ ] Confirm the current branch and the worktree state.
- [ ] Confirm that `provider-request-messages.ts` currently enables MCS unconditionally.
- [ ] Confirm there is currently no first-class disabled MCS path.
- [ ] Run the focused baseline tests.

### Steps

1. Check the git state:

```bash
git status --short --branch
```

Expected: on the target MCS working branch, with no unrelated dirty files.

2. Run the baseline tests:

```bash
pnpm --filter @spark/core exec vitest run tests/provider-request-messages.test.ts tests/prompt-attachments.test.ts tests/runtime-reminders.test.ts
```

Expected: all pass before implementation. If any fail, investigate first, and do not enter implementation.

## Phase 1: Add the general MCS Capability Utility

**Goal:** Add the dynamic capability judgment. It references the provider/baseURL pattern of WebSearch, but is designed to receive the full model/provider context, to avoid changing the projection layer again when a model-specific gate is added later.

**User confirmation point:** Pause after the unit tests and review are complete.

### Task 1.1: contracts-layer baseURL / fast-supported model lookup helper

**Files:**

- Add: `apps/spark-cli/packages/contracts/src/model/mid-conversation-system.ts`
- Modify: `apps/spark-cli/packages/contracts/src/model/index.ts`
- Test: `apps/spark-cli/packages/contracts/tests/mid-conversation-system.test.ts`

**Output interface:**

```ts
export function isMidConversationSystemCapableBaseURL(
  baseURL: string | undefined,
): boolean;

export function isFastSupportedModel(modelId: string | undefined): boolean;
```

**Test:**

```ts
import { describe, expect, it } from "vitest";
import {
  isFastSupportedModel,
  isMidConversationSystemCapableBaseURL,
} from "../src/model/mid-conversation-system.js";

describe("isMidConversationSystemCapableBaseURL", () => {
  it.each([
    "https://bigmodel.cn/api/anthropic",
    "https://open.bigmodel.cn/api/anthropic",
    "https://open.bigmodel.cn/api/anthropic",
    "https://z.ai/api/anthropic",
    "https://api.z.ai/api/anthropic",
    "https://deepseek.com/anthropic",
    "https://api.deepseek.com/anthropic",
    "https://z.ai/api/anthropic",
    "https://zcode.z.ai/api/anthropic",
    "api.z.ai/api/anthropic",
  ])("allows %s", (baseURL) => {
    expect(isMidConversationSystemCapableBaseURL(baseURL)).toBe(true);
  });

  it.each([
    undefined,
    "",
    "https://provider.example/anthropic",
    "https://bigmodel.cn.example/anthropic",
    "https://z.ai.example/anthropic",
    "https://deepseek.com.example/anthropic",
    "https://z.ai.example/anthropic",
    "https://example.com/anthropic?redirect=https://api.z.ai",
  ])("rejects %s", (baseURL) => {
    expect(isMidConversationSystemCapableBaseURL(baseURL)).toBe(false);
  });
});

describe("isFastSupportedModel", () => {
  it.each([
    "claude-opus-4-8",
    " claude-opus-4-8 ",
    "CLAUDE-OPUS-4-8",
    "anthropic.claude-opus-4-8",
    "us.anthropic.claude-opus-4-8",
    "bedrock/us.anthropic.claude-opus-4-8",
    "claude-opus-4-8-cc[1m]",
    " claude-opus-4-8-cc[1m] ",
    "claude-opus-4-8-cc",
    "claude-opus-4-8[1m]",
    "claude-opus-4-8-preview",
    "claude-opus-4-8-latest",
  ])("matches %s", (modelId) => {
    expect(isFastSupportedModel(modelId)).toBe(true);
  });

  it.each([
    undefined,
    "",
    "claude-opus-4-7",
    "claude-opus-4-80",
    "claude-sonnet-4-8",
    "not-claude-opus-4-8",
    "my_claude-opus-4-8",
    "glm-5.2",
    " GLM-5.2 ",
    "zai/glm-5.2",
    "z.ai/glm-5.2",
    "bigmodel/glm-5.2-latest",
    "glm-5.1",
    "glm-5.20",
    "not-glm-5.2",
    "my_glm-5.2",
  ])("rejects %s", (modelId) => {
    expect(isFastSupportedModel(modelId)).toBe(false);
  });
});
```

Run first and confirm it fails:

```bash
pnpm --filter @spark/contracts exec vitest run tests/mid-conversation-system.test.ts
```

Implementation:

```ts
const MID_CONVERSATION_SYSTEM_CAPABLE_BASE_HOSTS = [
  "bigmodel.cn",
  "z.ai",
  "deepseek.com",
  "z.ai",
] as const;

const FAST_SUPPORTED_MODEL_MARKERS = ["claude-opus-4-8"] as const;
const FAST_SUPPORTED_MODEL_PREFIX_BOUNDARIES = new Set([".", "/", ":"]);
const FAST_SUPPORTED_MODEL_SUFFIX_BOUNDARIES = new Set(["-", "[", ".", "/", ":", "@", "_"]);

export function isFastSupportedModel(modelId: string | undefined): boolean {
  const name = modelId?.trim().toLowerCase();
  if (!name) return false;

  return FAST_SUPPORTED_MODEL_MARKERS.some((marker) =>
    modelNameContainsFastSupportedMarker(name, marker),
  );
}

function modelNameContainsFastSupportedMarker(name: string, marker: string): boolean {
  let index = name.indexOf(marker);
  while (index !== -1) {
    const before = index === 0 ? undefined : name[index - 1];
    const afterIndex = index + marker.length;
    const after = afterIndex >= name.length ? undefined : name[afterIndex];

    if (
      (!before || FAST_SUPPORTED_MODEL_PREFIX_BOUNDARIES.has(before)) &&
      (!after || FAST_SUPPORTED_MODEL_SUFFIX_BOUNDARIES.has(after))
    ) {
      return true;
    }

    index = name.indexOf(marker, index + 1);
  }

  return false;
}

export function isMidConversationSystemCapableBaseURL(
  baseURL: string | undefined,
): boolean {
  const host = hostnameFromBaseURL(baseURL);
  if (!host) return false;
  return MID_CONVERSATION_SYSTEM_CAPABLE_BASE_HOSTS.some(
    (allowedHost) => host === allowedHost || host.endsWith(`.${allowedHost}`),
  );
}

function hostnameFromBaseURL(baseURL: string | undefined): string | undefined {
  const trimmed = baseURL?.trim();
  if (!trimmed) return undefined;
  try {
    return new URL(trimmed).hostname.toLowerCase();
  } catch {
    try {
      return new URL(`https://${trimmed}`).hostname.toLowerCase();
    } catch {
      return undefined;
    }
  }
}
```

Add the export in `apps/spark-cli/packages/contracts/src/model/index.ts`:

```ts
export * from "./mid-conversation-system.js";
```

Verification:

```bash
pnpm --filter @spark/contracts exec vitest run tests/mid-conversation-system.test.ts
```

### Task 1.2: Full capability context in the core layer

**Files:**

- Add: `apps/spark-cli/packages/core/src/runtime/helpers/mid-conversation-system.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/index.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-mcs-capability.test.ts`

**Output interface:**

```ts
export interface MidConversationSystemCapabilityContext {
  modelRef: ModelRef;
  connection: ModelConnectionInfo;
}

type SanitizedModelConnectionInfo = Omit<ModelConnectionInfo, "apiKey" | "headers">;

export interface ResolvedMidConversationSystemCapabilityContext {
  baseURL?: string;
  connection: SanitizedModelConnectionInfo;
  modelId: string;
  modelRef: ModelRef;
  providerId: string;
  providerKind: ModelConnectionInfo["providerKind"];
}

export type MidConversationSystemCapabilityReason =
  | "supported"
  | "missing_model_connection_port"
  | "resolve_connection_failed"
  | "unsupported_provider_kind"
  | "unsupported_base_url";

export interface MidConversationSystemCapabilityDecision {
  useMidConversationSystem: boolean;
  reason: MidConversationSystemCapabilityReason;
  context?: ResolvedMidConversationSystemCapabilityContext;
}

export function evaluateMidConversationSystemCapability(
  context: MidConversationSystemCapabilityContext,
): MidConversationSystemCapabilityDecision;

export function resolveMidConversationSystemCapability(input: {
  modelConnectionPort?: ModelConnectionPort;
  modelRef: ModelRef;
}): MidConversationSystemCapabilityDecision;
```

**Key design:**

- `evaluateMidConversationSystemCapability(...)` receives the full `ModelConnectionInfo`, so it can see:
  - `connection.model.modelId`
  - `connection.providerId`
  - `connection.providerKind`
  - `connection.baseURL`
  - `connection.providerOptions`
  - `modelRef.role`
  - `modelRef.source`
  - `modelRef.variant`
- The initial version judges only by `providerKind` + `baseURL`.
- `apiKey` / `headers` may exist in the input `connection`, but must not be output to logs or trajectories; the returned decision context contains only the redacted connection.

**Test focus:**

- An allowlisted anthropic provider returns supported.
- A non-anthropic provider returns unsupported.
- An unknown baseURL returns unsupported.
- A missing `modelConnectionPort` returns a disabled decision.
- A resolve connection that throws returns a disabled decision.
- The full current model/provider information can be read from the decision context.

Test snippet:

```ts
import { describe, expect, it } from "vitest";
import {
  ModelRefSource,
  ModelRole,
  createModelId,
  createModelProviderId,
  type ModelConnectionInfo,
  type ModelConnectionPort,
  type ModelRef,
} from "@spark/contracts";
import {
  evaluateMidConversationSystemCapability,
  resolveMidConversationSystemCapability,
} from "../src/runtime/helpers/mid-conversation-system.js";

const modelRef: ModelRef = {
  providerId: createModelProviderId("test"),
  modelId: createModelId("claude-opus-4-20250514"),
  role: ModelRole.Main,
  source: ModelRefSource.Config,
  variant: "first-party",
};

function connection(
  input: Partial<ModelConnectionInfo> = {},
): ModelConnectionInfo {
  return {
    apiKey: "secret-api-key",
    baseURL: "https://api.z.ai/api/anthropic",
    headers: { Authorization: "Bearer secret-token" },
    model: modelRef,
    providerId: "test",
    providerKind: "anthropic",
    ...input,
  } as ModelConnectionInfo;
}

describe("evaluateMidConversationSystemCapability", () => {
  it("enables MCS for anthropic providers on allowlisted baseURL", () => {
    expect(
      evaluateMidConversationSystemCapability({
        modelRef,
        connection: connection(),
      }),
    ).toMatchObject({
      reason: "supported",
      useMidConversationSystem: true,
    });
  });

  it("keeps safe current model/provider context available to the decision function", () => {
    const currentModelRef: ModelRef = {
      providerId: createModelProviderId("anthropic-provider"),
      modelId: createModelId("claude-opus-4-1-20260101"),
      role: ModelRole.Subagent,
      source: ModelRefSource.Session,
      variant: "first-party",
    };
    const currentConnection = connection({
      model: currentModelRef,
      providerId: "anthropic-provider",
      providerOptions: { routing: "first-party" },
    });

    const decision = evaluateMidConversationSystemCapability({
      modelRef: currentModelRef,
      connection: currentConnection,
    });

    expect(decision.useMidConversationSystem).toBe(true);
    if (!decision.context) throw new Error("expected capability context");
    expect(decision.context.modelRef).toBe(currentModelRef);
    expect(decision.context.connection).toEqual({
      baseURL: "https://api.z.ai/api/anthropic",
      model: currentModelRef,
      providerId: "anthropic-provider",
      providerKind: "anthropic",
      providerOptions: { routing: "first-party" },
    });
    expect("apiKey" in decision.context.connection).toBe(false);
    expect("headers" in decision.context.connection).toBe(false);
    expect(decision.context.modelId).toBe("claude-opus-4-1-20260101");
    expect(decision.context.providerId).toBe("anthropic-provider");
    expect(decision.context.providerKind).toBe("anthropic");
    expect(decision.context.baseURL).toBe("https://api.z.ai/api/anthropic");
  });
});
```

Verification:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-mcs-capability.test.ts
```

## Phase 2: Make the Provider Projection Aware of the Capability

**Goal:** `buildProviderRequestMessages(...)` adds a `useMidConversationSystem` parameter. When MCS is on, keep the current role system projection; when MCS is off, take the legacy user system-reminder path, and restore the legacy bubble-up ordering.

**User confirmation point:** Pause after the unit tests and review are complete.

### Task 2.1: Builder parameter and legacy reorder

**Files:**

- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/provider-request-messages.ts`
- Test: `apps/spark-cli/packages/core/tests/provider-request-messages.test.ts`

**Interface change:**

```ts
export function buildProviderRequestMessages(input: {
  entries: readonly RuntimeMessageEntry[];
  applyCacheControl?: boolean;
  useMidConversationSystem?: boolean;
}): ProviderRequestMessageProjectionResult;
```

**Test:**

```ts
it("projects MCS-capable attachments as system messages when MCS is enabled", () => {
  const entries = [
    entry(user("Summarize notes."), "real_user"),
    attachment(
      "prompt_attachment",
      "Called the Read tool with the following input: {}",
    ),
    attachment("output_style", "Terse output style is active."),
  ] satisfies RuntimeMessageEntry[];

  expect(
    buildProviderRequestMessages({
      entries,
      useMidConversationSystem: true,
    }).messages,
  ).toEqual([
    { role: "user", content: "Summarize notes." },
    {
      role: "system",
      content:
        "Called the Read tool with the following input: {}\n\nTerse output style is active.",
    },
  ]);
});

it("renders MCS-capable attachments as legacy user system reminders when MCS is disabled", () => {
  const entries = [
    entry(user("Summarize notes."), "real_user"),
    attachment(
      "prompt_attachment",
      "Called the Read tool with the following input: {}",
    ),
  ] satisfies RuntimeMessageEntry[];

  expect(
    buildProviderRequestMessages({
      entries,
      useMidConversationSystem: false,
    }).messages,
  ).toEqual([
    {
      role: "user",
      content:
        "<system-reminder>\nCalled the Read tool with the following input: {}\n</system-reminder>",
    },
    { role: "user", content: "Summarize notes." },
  ]);
});
```

**Implementation points:**

- Only `useMidConversationSystem === true` calls `projectMidConversationSystemEntries(...)`.
- When `useMidConversationSystem !== true`, the MCS projector is not called.
- `reorderAttachmentLikeEntries(...)` adds a parameter:

```ts
interface AttachmentReorderOptions {
  includeMidConversationSystemAttachments: boolean;
}
```

- MCS on: `includeMidConversationSystemAttachments: false`.
- MCS off: `includeMidConversationSystemAttachments: true`, so that attachments that were originally MCS-capable return to the legacy bubble-up ordering.

Verification:

```bash
pnpm --filter @spark/core exec vitest run tests/provider-request-messages.test.ts tests/prompt-attachments.test.ts tests/message-history.test.ts
```

## Phase 3: Connect the Dynamic Capability to All Runtime Request Paths

**Goal:** The main turn, compact, microcompact, token estimation and target verification all use the same capability decision, to avoid a split of the provider-visible shape across different request paths.

**User confirmation point:** Pause after the focused tests and code review are complete.

### Task 3.1: Add the runtime wrapper

**Files:**

- Add: `apps/spark-cli/packages/core/src/runtime/helpers/runtime-provider-request-messages.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/index.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-mcs-capability.test.ts`

**Output interface:**

```ts
export function resolveRuntimeMidConversationSystemCapability(
  runtime: Pick<
    AgentRuntimeInternal,
    "defaultModelRef" | "modelConnectionPort"
  >,
): MidConversationSystemCapabilityDecision;

export function buildRuntimeProviderRequestMessages(
  runtime: Pick<
    AgentRuntimeInternal,
    "defaultModelRef" | "modelConnectionPort"
  >,
  input: {
    entries: readonly RuntimeMessageEntry[];
    applyCacheControl?: boolean;
  },
): ProviderRequestMessageProjectionResult;
```

**Implementation:**

```ts
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  resolveMidConversationSystemCapability,
  type MidConversationSystemCapabilityDecision,
} from "./mid-conversation-system.js";
import {
  buildProviderRequestMessages,
  type ProviderRequestMessageProjectionResult,
} from "./provider-request-messages.js";

export function resolveRuntimeMidConversationSystemCapability(
  runtime: Pick<
    AgentRuntimeInternal,
    "defaultModelRef" | "modelConnectionPort"
  >,
): MidConversationSystemCapabilityDecision {
  return resolveMidConversationSystemCapability({
    modelConnectionPort: runtime.modelConnectionPort,
    modelRef: runtime.defaultModelRef,
  });
}

export function buildRuntimeProviderRequestMessages(
  runtime: Pick<
    AgentRuntimeInternal,
    "defaultModelRef" | "modelConnectionPort"
  >,
  input: {
    entries: readonly RuntimeMessageEntry[];
    applyCacheControl?: boolean;
  },
): ProviderRequestMessageProjectionResult {
  const decision = resolveRuntimeMidConversationSystemCapability(runtime);
  return buildProviderRequestMessages({
    ...input,
    useMidConversationSystem: decision.useMidConversationSystem,
  });
}
```

**Test focus:**

- Under an allowlisted anthropic connection, the `output_style` attachment is projected as `role: "system"`.
- Under a non-anthropic connection, the `output_style` attachment is projected as a legacy user `<system-reminder>`, and bubbles before the real user.

Verification:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-mcs-capability.test.ts tests/provider-request-messages.test.ts
```

### Task 3.2: Replace the runtime call sites

**Files:**

- Modify: `apps/spark-cli/packages/core/src/runtime/methods/turn-loop.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/compact.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/compact-active.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/compact-active-helpers.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/compact.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/target-completion-verification.ts`
- If the current code has a separate microcompact runtime method, modify the corresponding file too.

**main turn：**

```ts
const providerProjection = buildRuntimeProviderRequestMessages(this, {
  entries: this.messageHistory.toRuntimeEntries(),
  applyCacheControl: true,
});
```

**compact sizing：**

```ts
const activeMessages = buildRuntimeProviderRequestMessages(this, {
  entries: this.messageHistory.toRuntimeEntries(),
  applyCacheControl: false,
}).messages;
```

**compact summary：**

```ts
const useMidConversationSystem =
  resolveRuntimeMidConversationSystemCapability(this).useMidConversationSystem;
```

Then pass `useMidConversationSystem` into:

```ts
estimateRuntimeEntryTokens(activeEntries, { useMidConversationSystem });
buildCompactSummaryRequestMessages(entriesForSummary, compactPrompt, {
  useMidConversationSystem,
});
estimateRuntimeEntryTokens(postCompactEntries, { useMidConversationSystem });
```

**microcompact：**

```ts
const useMidConversationSystem =
  resolveRuntimeMidConversationSystemCapability(this).useMidConversationSystem;
```

Then pass it into `maybeLocalMicrocompactRuntimeEntries(...)`.

**target verification：**

```ts
const projection = buildRuntimeProviderRequestMessages(this, {
  entries,
  applyCacheControl: false,
});
```

Verification:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-tool-loop.test.ts tests/runtime-compact.test.ts tests/microcompact.test.ts tests/provider-request-messages.test.ts tests/runtime-mcs-capability.test.ts
```

## Phase 4: Prompt-trajectory E2E Verification

**Goal:** Use a real provider-visible trajectory to prove that the same session/request gets the correct shape under different provider capabilities.

**User confirmation point:** After the E2E artifacts are generated, pause for the user to review.

### Checklist

- [ ] Prepare a fixture that contains a real user prompt.
- [ ] The fixture triggers at least one text file prompt attachment.
- [ ] The fixture triggers at least one runtime reminder, such as `output_style` or `todo_reminder`.
- [ ] Under an allowlisted anthropic provider, verify the reminder is `role: "system"`.
- [ ] Under an unsupported provider, verify the reminder is a user `<system-reminder>`, and the attachment-like reminder bubbles before the real user.
- [ ] Output the artifacts to `apps/spark-cli/out/` for easy review.

### Commands

Build first:

```bash
pnpm --filter @spark/contracts build
pnpm --filter @spark/core build
```

Expected snippet for an MCS-capable provider:

```json
[
  { "role": "user", "content": "..." },
  { "role": "system", "content": "Called the Read tool..." }
]
```

Expected snippet for an unsupported provider:

```json
[
  {
    "role": "user",
    "content": "<system-reminder>\nCalled the Read tool..."
  },
  { "role": "user", "content": "..." }
]
```

## Phase 5: Docs, Worklog, Final Verification

**Goal:** Update the MCS plan status and the worklog, and complete the final engineering verification.

### Checklist

- [x] Update the related MCS plan status, stating that this is currently a dynamic capability gate.
- [x] Update `apps/spark-cli/worklogs/trajectory-align-log.md`, recording the brief, the core change idea and the effective scope aggregated by day.
- [x] Confirm that no sensitive connection fields are output.
- [x] Confirm that there is no producer-layer fork.
- [x] Confirm that the disabled path has restored the legacy bubble-up ordering.
- [x] Confirm that the enabled path keeps the current MCS projection.

### Phase 5 execution record (2026-06-24)

- The MCS plan doc has been updated to the dynamic capability gate wording: the MCS enabled path keeps `role: "system"`; the MCS disabled path falls back to the legacy user `<system-reminder>`, and restores attachment-like bubble-up.
- The capability judgment reads `ModelRef` and the resolved `ModelConnectionInfo` only in the runtime wrapper / helper; the provider request builder does not read provider/model information, and only consumes the `useMidConversationSystem` boolean.
- 2026-07-09 follow-up: added a CLI-only `--force-mcs` runtime override, used to force an Anthropic provider to bypass the model/baseURL allowlist. This switch is allowed only on the `--prompt` / `--target` / `tui` runtime paths, is not written to persistent config, and does not affect the default automatic judgment; a non-Anthropic provider still turns MCS off.
- The producer layer still only produces source-aware runtime attachment entries, with no fork by provider.
- Sensitive connection field check: the new helper does not log, persist or output `apiKey` / `headers`, and `decision.context.connection` removes these two fields before returning.
- Prompt-trajectory evidence: `apps/spark-cli/out/mcs-dynamic-capability/enabled` and `apps/spark-cli/out/mcs-dynamic-capability/disabled`. In the enabled case the reminder is a mid-history `role: "system"`; in the disabled case the reminder is a legacy user `<system-reminder>` located before the real user prompt.
- Verification: focused Vitest and `pnpm typecheck` pass; `pnpm lint` was run, but is blocked by pre-existing repo max-lines / unused lint items, and no lint errors were found in the newly added MCS helper files.

### Final verification commands

```bash
pnpm --filter @spark/contracts exec vitest run tests/mid-conversation-system.test.ts
pnpm --filter @spark/core exec vitest run tests/runtime-mcs-capability.test.ts tests/provider-request-messages.test.ts tests/prompt-attachments.test.ts tests/runtime-reminders.test.ts
pnpm typecheck
pnpm lint
```

If `pnpm typecheck` or `pnpm lint` fails because of pre-existing repo problems, the delivery note must clearly distinguish: problems introduced by this change vs pre-existing problems.

## Risks and Safeguards

| Risk                                                    | Safeguard                                                                          |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Provider capability judgment is scattered across multiple call sites | Only the runtime wrapper may call the capability resolver, and the provider builder only receives a boolean. |
| A later model-specific gate needs a refactor            | The capability resolver receives the full context, including `ModelRef` and `ModelConnectionInfo`. |
| With MCS disabled, the provider-visible shape differs from legacy | `includeMidConversationSystemAttachments: true` restores the legacy bubble-up. |
| `apiKey` / `headers` leak into logs or trajectories     | The decision may hold the context, but no logging/snapshot may output the full connection. |
| The compact/microcompact and main turn shapes split     | All request paths share `resolveRuntimeMidConversationSystemCapability(...)`.      |

## Self-check checklist

- [x] The MCS enable condition is defined only in the capability resolver.
- [x] `buildProviderRequestMessages(...)` does not read provider/model information.
- [x] The producer does not change how entries are generated according to the provider.
- [x] The enabled path provider-visible output has role system.
- [x] The disabled path provider-visible output has a user `<system-reminder>`.
- [x] The disabled path restores the attachment bubble-up.
- [x] prompt-trajectory can show the shape difference under the two provider capabilities.
- [x] No automatic commit.
