# Model Media Capability Projection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** For models that explicitly do not support image or media input, replace media content with a stable text placeholder before the final provider-visible request is built, so later requests never keep failing 400 on historical images or tool images.

**Architecture:** Never gate at the entry branches like sending images, dragging images, or Read/Bash/MCP tool outputs; the real session history keeps the original media, and provider-visible messages are projected into text at the core runtime's last hop. The adapter side keeps a second fallback, ensuring even calls that bypass core never send explicitly unsupported media to the AI SDK provider.

**Tech Stack:** TypeScript, `@spark/core` runtime, `@spark/adapters` AI SDK adapter, `@spark/contracts` model catalog/protocol schemas, Vitest, pnpm.

## Global Constraints

- Never auto-commit while executing, unless the user explicitly asks.
- Bug fixes must leave a Chinese comment explaining the cause and why it is fixed this way.
- Never change UI entry behavior, never forbid the user from sending, dragging or producing media through tools.
- Never permanently textualize the real session history; only the provider-visible request, model-io and trajectory request bodies are affected.
- Capability checks must use tri-state semantics: `true` means explicitly supported, `false` explicitly unsupported, `undefined` unknown and never stripped, avoiding harm to custom vision providers.
- Logs go through `debug`, never recording data URLs or media payloads.
- After the changes, `pnpm typecheck` and `pnpm lint` must run; if they are slow or the environment blocks them, state the unverified items at the end.

---

## Current Root Cause

The current implementation has two pieces of the capability, but they never close the loop:

- `apps/spark-cli/packages/core/src/runtime/helpers/media-budget.ts` only strips historical media by request-body byte budget, protecting the newest user media by default, with no idea whether the current model supports images.
- `apps/spark-cli/packages/adapters/src/model/transform.ts` already supports `supportsImages` / `supportsPdf` / `stripMedia`, but `apps/spark-cli/packages/adapters/src/model/runner-options.ts` never passes the resolved model capability when calling `toAiSdkMessages`.
- `apps/spark-cli/packages/bootstrap/src/app/session-facade.ts` refreshes only `contextWindow`, `maxOutputTokens` and `modelProviderOptions` on a dynamic model switch, never the media input capability.
- `ModelCapability.supportsImages` is a boolean; reading the merged capability directly misjudges some custom models that "never declared the capability" as false.

---

## File Structure

- Create: `apps/spark-cli/packages/core/src/runtime/helpers/media-capability.ts`
  - Owns the provider request media capability projection, placeholder text generation and debug log context.
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/index.ts`
  - Exports the media capability helper.
- Modify: `apps/spark-cli/packages/core/src/runtime/types.ts`
  - Adds the current model's input media capability to `AgentRuntimeConfig`.
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/config.ts`
  - `updateConfig` supports dynamically refreshing the media capability.
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/model.ts`
  - Applies the capability projection before `projectMessagesForMediaBudget`.
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/compact-active.ts`
  - Compact requests stay text-only; the capability projection may be reused, but media-free is ultimately guaranteed by `maxMediaBytes: 0`.
- Modify: `apps/spark-cli/packages/contracts/src/model/catalog.ts`
  - Extends the catalog override/capability PDF input capability fields.
- Modify: `packages/shared/src/forge-protocol/index.ts`
  - If the UI or remote protocol needs to show/pass the PDF capability, adds optional schema fields.
- Modify: `apps/spark-cli/packages/bootstrap/src/app/model-selection.ts`
  - Adds `resolveRuntimeModelInputCapabilities`, resolving the current model's media capability tri-state.
- Modify: `apps/spark-cli/packages/bootstrap/src/app/runtime-config.ts`
  - Injects the current main model's media capability at runtime init.
- Modify: `apps/spark-cli/packages/bootstrap/src/app/session-facade.ts`
  - Refreshes the runtime media capability in sync at `setModel`.
- Modify: `apps/spark-cli/packages/bootstrap/src/forge-protocol/workspace-model-catalog.ts`
  - Refreshes the media capability in sync when a provider catalog hot update affects the current model.
- Modify: `apps/spark-cli/packages/bootstrap/src/model-config.ts`
  - Carries the model media capability index when creating the AI SDK registry config.
- Modify: `apps/spark-cli/packages/adapters/src/model/registry.ts`
  - Adds `inputMediaCapabilities` to `AiSdkResolvedModel`.
- Modify: `apps/spark-cli/packages/adapters/src/model/runner-options.ts`
  - Passes the resolved media capability to `toAiSdkMessages`.
- Modify: `apps/spark-cli/packages/adapters/src/model/transform.ts`
  - Changes the unsupported media fallback text to a neutral placeholder, never nudging the model to apologize every turn.
- Test: `apps/spark-cli/packages/core/tests/media-capability.test.ts`
- Test: `apps/spark-cli/packages/core/tests/media-budget.test.ts`
- Test: `apps/spark-cli/packages/adapters/tests/model-transform.test.ts`
- Test: `apps/spark-cli/packages/adapters/tests/model-transform-tool-media.test.ts`
- Test: `apps/spark-cli/packages/bootstrap/tests/model-selection.test.ts`
- Test: `apps/spark-cli/packages/bootstrap/tests/model-config.test.ts`
- Test: `apps/spark-cli/packages/bootstrap/tests/runtime-config.test.ts`

---

### Task 1: Add Core Media Capability Projection

**Files:**
- Create: `apps/spark-cli/packages/core/src/runtime/helpers/media-capability.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/index.ts`
- Test: `apps/spark-cli/packages/core/tests/media-capability.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ModelInputMediaCapabilities {
    supportsImages?: boolean;
    supportsPdf?: boolean;
  }

  export interface MediaCapabilityProjection {
    messages: ModelInputMessage[];
    omittedMediaCount: number;
    omittedImageCount: number;
    omittedPdfCount: number;
    retainedMediaCount: number;
  }

  export function projectMessagesForMediaCapabilities(
    messages: ModelInputMessage[],
    capabilities: ModelInputMediaCapabilities | undefined,
  ): MediaCapabilityProjection;

  export function logMediaCapabilityProjection(
    logger: Logger | undefined,
    traceContext: TraceContext,
    projection: MediaCapabilityProjection,
    options: { event: string; message: string; model: string },
  ): void;
  ```
- Consumes: `modelMessageContentToText`, `traceContextToLogContext`, `ModelInputMessage`, `ModelMessageContentBlock`.

- [ ] **Step 1: Write failing tests**

  Add `apps/spark-cli/packages/core/tests/media-capability.test.ts` with cases:

  ```ts
  import { describe, expect, it } from "vitest";
  import type { ModelInputMessage } from "@spark/contracts";
  import { projectMessagesForMediaCapabilities } from "../src/runtime/helpers/media-capability.js";

  describe("model request media capability projection", () => {
    it("replaces user image blocks when the model explicitly does not support images", () => {
      const messages: ModelInputMessage[] = [
        {
          role: "user",
          content: [
            { type: "text", text: "describe this" },
            {
              type: "image",
              mediaType: "image/png",
              dataUrl: "data:image/png;base64,aW1hZ2U=",
              source: { id: "image-1", kind: "inline", placeholder: "[image #1]" },
            },
          ],
        },
      ];

      const result = projectMessagesForMediaCapabilities(messages, { supportsImages: false });

      expect(result.omittedMediaCount).toBe(1);
      expect(result.omittedImageCount).toBe(1);
      expect(result.retainedMediaCount).toBe(0);
      expect(result.messages).not.toBe(messages);
      expect(result.messages[0]?.content).toEqual([
        { type: "text", text: "describe this" },
        {
          type: "text",
          text: "[Attached image/png: [image #1]]\n[Media omitted from provider request because the selected model does not support image input.]",
        },
      ]);
    });

    it("keeps image blocks when support is true or unknown", () => {
      const image = {
        type: "image" as const,
        mediaType: "image/png",
        dataUrl: "data:image/png;base64,aW1hZ2U=",
      };
      const messages: ModelInputMessage[] = [{ role: "user", content: [image] }];

      expect(projectMessagesForMediaCapabilities(messages, { supportsImages: true }).messages).toBe(
        messages,
      );
      expect(projectMessagesForMediaCapabilities(messages, {}).messages).toBe(messages);
      expect(projectMessagesForMediaCapabilities(messages, undefined).messages).toBe(messages);
    });

    it("replaces PDF file data when PDF support is explicitly false", () => {
      const messages: ModelInputMessage[] = [
        {
          role: "user",
          content: [
            {
              type: "file",
              mediaType: "application/pdf",
              name: "report.pdf",
              dataUrl: "data:application/pdf;base64,cGRm",
            },
          ],
        },
      ];

      const result = projectMessagesForMediaCapabilities(messages, { supportsPdf: false });

      expect(result.omittedPdfCount).toBe(1);
      expect(result.messages[0]?.content).toEqual([
        {
          type: "text",
          text: "[Attached application/pdf: report.pdf]\n[Media omitted from provider request because the selected model does not support PDF input.]",
        },
      ]);
    });
  });
  ```

- [ ] **Step 2: Run tests and verify they fail**

  Run:

  ```bash
  pnpm --filter @spark/core exec vitest run tests/media-capability.test.ts
  ```

  Expected: fail because `media-capability.ts` does not exist.

- [ ] **Step 3: Implement helper**

  Implement the exported interfaces and functions in `media-capability.ts`.

  Required behavior:
  - If `capabilities?.supportsImages === false`, replace every `image` block with a text block.
  - If `capabilities?.supportsPdf === false`, replace `file` blocks whose `mediaType` is `application/pdf` and whose provider-visible payload is `dataUrl` without extracted `text`.
  - If capability is `true` or `undefined`, keep media unchanged.
  - Clone only when a block changes; return original `messages` array when no media is omitted.
  - Preserve `toolCalls` and `cacheControl` by shallow clone only when message content changes.
  - Use Chinese code comments only for non-obvious bugfix rationale.

- [ ] **Step 4: Export helper**

  Add this line to `apps/spark-cli/packages/core/src/runtime/helpers/index.ts`:

  ```ts
  export * from "./media-capability.js";
  ```

- [ ] **Step 5: Run focused tests**

  Run:

  ```bash
  pnpm --filter @spark/core exec vitest run tests/media-capability.test.ts
  ```

  Expected: all tests pass.

---

### Task 2: Apply Projection in Runtime Provider Requests

**Files:**
- Modify: `apps/spark-cli/packages/core/src/runtime/types.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/config.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/model.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/compact-active.ts`
- Test: `apps/spark-cli/packages/core/tests/media-budget.test.ts`

**Interfaces:**
- Consumes: `ModelInputMediaCapabilities`, `projectMessagesForMediaCapabilities`, `logMediaCapabilityProjection`.
- Produces: `AgentRuntimeConfig.modelInputMediaCapabilities?: ModelInputMediaCapabilities`.

- [ ] **Step 1: Write failing runtime tests**

  Extend `apps/spark-cli/packages/core/tests/media-budget.test.ts` with:

  ```ts
  it("textifies current user media for text-only models before applying media budget", async () => {
    const requests: ModelInputMessage[][] = [];
    const runtime = new AgentRuntime(
      createSessionId("runtime-media-capability-text-only"),
      {
        mode: "plan",
        modelInputMediaCapabilities: { supportsImages: false },
        workingDirectory: "/tmp/forge-runtime-media-capability-text-only",
      },
      {
        eventStore: createTestSessionEventStore(),
        modelAdapter: {
          async generateText(request: { messages: ModelInputMessage[] }) {
            requests.push(request.messages);
            return {
              finishReason: "stop",
              text: "ok",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          },
        } as never,
      },
    );

    await runtime.executeTurn("describe [image #1]", [
      { type: "image", path: "[image #1]", content: imageDataUrl(5 * 1024 * 1024) },
    ]);

    expect(requestImageBlocks(requests[0] ?? [])).toHaveLength(0);
    expect(requestTextBlocks(requests[0] ?? []).join("\n")).toContain(
      "does not support image input",
    );
  });

  it("keeps current user media for models with unknown image support", async () => {
    const requests: ModelInputMessage[][] = [];
    const runtime = new AgentRuntime(
      createSessionId("runtime-media-capability-unknown"),
      {
        mode: "plan",
        modelInputMediaCapabilities: {},
        workingDirectory: "/tmp/forge-runtime-media-capability-unknown",
      },
      {
        eventStore: createTestSessionEventStore(),
        modelAdapter: {
          async generateText(request: { messages: ModelInputMessage[] }) {
            requests.push(request.messages);
            return {
              finishReason: "stop",
              text: "ok",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          },
        } as never,
      },
    );

    await runtime.executeTurn("describe [image #1]", [
      { type: "image", path: "[image #1]", content: imageDataUrl(128) },
    ]);

    expect(requestImageBlocks(requests[0] ?? [])).toHaveLength(1);
  });
  ```

- [ ] **Step 2: Run tests and verify they fail**

  Run:

  ```bash
  pnpm --filter @spark/core exec vitest run tests/media-budget.test.ts
  ```

  Expected: TypeScript or runtime failure because `modelInputMediaCapabilities` is not defined and projection is not applied.

- [ ] **Step 3: Add runtime config field**

  In `apps/spark-cli/packages/core/src/runtime/types.ts`, import or re-export the capability type and add:

  ```ts
  modelInputMediaCapabilities?: ModelInputMediaCapabilities;
  ```

  to `AgentRuntimeConfig`.

- [ ] **Step 4: Allow dynamic config refresh**

  In `apps/spark-cli/packages/core/src/runtime/methods/config.ts`, include `"modelInputMediaCapabilities"` in the `Pick<AgentRuntimeConfig, ...>` union and apply:

  ```ts
  if ("modelInputMediaCapabilities" in patch) {
    this.config.modelInputMediaCapabilities = patch.modelInputMediaCapabilities;
  }
  ```

- [ ] **Step 5: Apply projection before budget in `runModelTextRequest`**

  In `apps/spark-cli/packages/core/src/runtime/methods/model.ts`, change the request projection order to:

  ```ts
  const capabilityProjection = projectMessagesForMediaCapabilities(
    options.messages,
    this.config.modelInputMediaCapabilities,
  );
  logMediaCapabilityProjection(this.logger, options.traceContext, capabilityProjection, {
    event: "model.request.media_capability_projection",
    message: "Model request media capability projection",
    model: formatModelRef(this.defaultModelRef),
  });
  const mediaProjection = projectMessagesForMediaBudget(capabilityProjection.messages, {
    latestRealUserMessageIndex: options.latestRealUserMessageIndex,
  });
  ```

  Then derive `projectedOptions` from `mediaProjection.messages`, not from raw `options.messages`.

- [ ] **Step 6: Keep compact request text-only**

  In `compact-active.ts`, leave the existing `projectMessagesForMediaBudget(..., { maxMediaBytes: 0, preserveLatestUserMedia: false })` behavior. Optionally apply capability projection before it for consistent logs; do not weaken the compact all-media stripping behavior.

- [ ] **Step 7: Run focused core tests**

  Run:

  ```bash
  pnpm --filter @spark/core exec vitest run tests/media-capability.test.ts tests/media-budget.test.ts
  ```

  Expected: all tests pass.

---

### Task 3: Resolve Runtime Capabilities from Model Catalog

**Files:**
- Modify: `apps/spark-cli/packages/contracts/src/model/catalog.ts`
- Modify: `packages/shared/src/forge-protocol/index.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/app/model-selection.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/app/runtime-config.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/app/session-facade.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/forge-protocol/workspace-model-catalog.ts`
- Test: `apps/spark-cli/packages/bootstrap/tests/model-selection.test.ts`
- Test: `apps/spark-cli/packages/bootstrap/tests/runtime-config.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export function resolveRuntimeModelInputCapabilities(
    modelRef: { modelId: string; providerId: string } | undefined,
    modelCatalog: ModelCatalogConfig,
  ): ModelInputMediaCapabilities | undefined;
  ```
- Consumes: `modelCatalog.overrides`, deterministic default policy for known model families, protocol model metadata.

- [ ] **Step 1: Write failing model-selection tests**

  Add cases to `apps/spark-cli/packages/bootstrap/tests/model-selection.test.ts`:

  ```ts
  it("resolves explicit text-only image capability as false", () => {
    expect(
      resolveRuntimeModelInputCapabilities(
        { providerId: "zai", modelId: "glm-text" },
        { overrides: { "zai/glm-text": { supportsImages: false } } },
      ),
    ).toEqual({ supportsImages: false });
  });

  it("does not treat missing image capability as unsupported", () => {
    expect(
      resolveRuntimeModelInputCapabilities(
        { providerId: "custom", modelId: "vision-maybe" },
        { overrides: { "custom/vision-maybe": { contextWindow: 128000 } } },
      ),
    ).toEqual({});
  });

  it("uses deterministic defaults for known text-only models", () => {
    expect(
      resolveRuntimeModelInputCapabilities(
        { providerId: "deepseek", modelId: "deepseek-v4-flash" },
        { overrides: {} },
      )?.supportsImages,
    ).toBe(false);
  });
  ```

- [ ] **Step 2: Run tests and verify they fail**

  Run:

  ```bash
  pnpm --filter @spark/bootstrap exec vitest run tests/model-selection.test.ts
  ```

  Expected: fail because `resolveRuntimeModelInputCapabilities` does not exist.

- [ ] **Step 3: Extend contracts for PDF capability**

  In `apps/spark-cli/packages/contracts/src/model/catalog.ts`, add optional PDF support fields:

  ```ts
  supportsPdf?: boolean;
  ```

  to `ModelCapabilityOverride` and `ModelCapability`. Keep it optional to avoid changing existing catalog records.

- [ ] **Step 4: Extend protocol schema only as optional metadata**

  In `packages/shared/src/forge-protocol/index.ts`, add optional `supportsPdf: z.boolean().optional()` next to existing `supportsImages` fields if model list consumers need to surface it. This must stay optional for backward compatibility.

- [ ] **Step 5: Implement tri-state resolver**

  In `model-selection.ts`, implement `resolveRuntimeModelInputCapabilities` so it:
  - returns `undefined` when `modelRef` is undefined;
  - reads `modelCatalog.overrides["provider/model"].supportsImages` and `.supportsPdf` first;
  - falls back only to deterministic defaults for known models;
  - never converts absent custom capability into `false`.

- [ ] **Step 6: Inject capability during runtime bootstrap**

  In `runtime-config.ts`, set:

  ```ts
  modelInputMediaCapabilities: options.runtimeConfig?.modelInputMediaCapabilities ??
    resolveRuntimeModelInputCapabilities(initialModelRef, configResult.config.modelCatalog),
  ```

- [ ] **Step 7: Refresh capability when session model changes**

  In `session-facade.ts` `setModel`, include:

  ```ts
  modelInputMediaCapabilities: resolveRuntimeModelInputCapabilities(
    modelRef,
    effectiveModelCatalog,
  ),
  ```

  in the `deps.runtime.updateConfig(...)` patch.

- [ ] **Step 8: Refresh capability when workspace catalog metadata changes**

  In `workspace-model-catalog.ts`, update the helper currently returning `contextWindow` and `maxOutputTokens` to also return `modelInputMediaCapabilities`. The existing `record.app.runtime.updateConfig(modelLimits)` call should then refresh all three fields together.

- [ ] **Step 9: Run bootstrap tests**

  Run:

  ```bash
  pnpm --filter @spark/bootstrap exec vitest run tests/model-selection.test.ts tests/runtime-config.test.ts
  ```

  Expected: all tests pass.

---

### Task 4: Wire Adapter-Side Capability Guard

**Files:**
- Modify: `apps/spark-cli/packages/bootstrap/src/model-config.ts`
- Modify: `apps/spark-cli/packages/adapters/src/model/registry.ts`
- Modify: `apps/spark-cli/packages/adapters/src/model/runner-options.ts`
- Modify: `apps/spark-cli/packages/adapters/src/model/transform.ts`
- Modify: `apps/spark-cli/packages/adapters/src/model/tool-result-media-projection.ts`
- Test: `apps/spark-cli/packages/bootstrap/tests/model-config.test.ts`
- Test: `apps/spark-cli/packages/adapters/tests/model-transform.test.ts`
- Test: `apps/spark-cli/packages/adapters/tests/model-transform-tool-media.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface AiSdkModelInputMediaCapabilities {
    supportsImages?: boolean;
    supportsPdf?: boolean;
  }

  export interface AiSdkModelRegistryConfig {
    inputMediaCapabilities?: Record<string, AiSdkModelInputMediaCapabilities>;
  }

  export interface AiSdkResolvedModel {
    inputMediaCapabilities?: AiSdkModelInputMediaCapabilities;
  }
  ```
- Consumes: capability resolver from bootstrap/model-selection or equivalent local registry config input.

- [ ] **Step 1: Write failing adapter tests**

  In `model-transform.test.ts`, change the unsupported image expectation to neutral text:

  ```ts
  expect((messages[0] as any).content).toEqual([
    {
      type: "text",
      text: "[Attached image/png]\n[Media omitted from provider request because the selected model does not support image input.]",
    },
  ]);
  ```

  In `model-transform-tool-media.test.ts`, add:

  ```ts
  it("does not project OpenAI-compatible tool images when images are explicitly unsupported", () => {
    const messages = toAiSdkMessages(
      [
        {
          role: "tool",
          content: [
            {
              type: "image",
              mediaType: "image/png",
              dataUrl: "data:image/png;base64,aW1hZ2U=",
            },
          ],
          toolCallId: "call_image",
          toolName: "Read",
        },
      ],
      { providerKind: "openai-compatible", supportsImages: false },
    );

    expect(messages).toHaveLength(1);
    expect((messages[0] as any).content[0].output).toEqual({
      type: "text",
      value: "[Attached image/png]",
    });
  });
  ```

- [ ] **Step 2: Run tests and verify expected failures**

  Run:

  ```bash
  pnpm --filter @spark/adapters exec vitest run tests/model-transform.test.ts tests/model-transform-tool-media.test.ts
  ```

  Expected: unsupported image test fails due current `ERROR: Cannot read...` text.

- [ ] **Step 3: Add registry capability field**

  In `registry.ts`, extend registry config and resolved model with `inputMediaCapabilities`. Store the record in `AiSdkModelRegistry` and include the resolved value based on `formatModelRef(ref)` or `"provider/model"` key.

- [ ] **Step 4: Pass capability into AI SDK message transform**

  In `runner-options.ts`, pass:

  ```ts
  supportsImages: input.resolved.inputMediaCapabilities?.supportsImages,
  supportsPdf: input.resolved.inputMediaCapabilities?.supportsPdf,
  ```

  to `toAiSdkMessages` in both `createGenerateTextOptions` and `createStreamTextOptions`.

- [ ] **Step 5: Neutralize adapter fallback wording**

  In `transform.ts`, replace unsupported image/PDF `ERROR` strings with the same neutral omission text as core. This keeps adapter behavior aligned if core is bypassed.

- [ ] **Step 6: Keep tool media projection bounded**

  In `tool-result-media-projection.ts`, preserve current behavior where `supportsImages === false` does not add follow-up image parts. Ensure the textual tool result remains available via `modelMessageContentToText`.

- [ ] **Step 7: Wire registry config from bootstrap**

  In `model-config.ts`, add a `modelCatalog?: ModelCatalogConfig` option to `CreateAiSdkModelRegistryConfigOptions`. Build `inputMediaCapabilities` for `main`, `lite`, and `available` targets using the same tri-state resolver. Do not put this data into providerOptions.

- [ ] **Step 8: Run adapter/bootstrap focused tests**

  Run:

  ```bash
  pnpm --filter @spark/adapters exec vitest run tests/model-transform.test.ts tests/model-transform-tool-media.test.ts
  pnpm --filter @spark/bootstrap exec vitest run tests/model-config.test.ts
  ```

  Expected: all tests pass.

---

### Task 5: End-to-End Request Shape Verification

**Files:**
- Modify if needed: `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`
- Modify if needed: `apps/spark-cli/packages/core/tests/runtime-trace.test.ts`

**Interfaces:**
- Consumes: runtime projection from Task 2 and catalog capability from Task 3.
- Produces: test evidence that user attachment media and tool-result media both disappear from text-only provider requests.

- [ ] **Step 1: Add a tool-loop regression**

  Extend `runtime-tool-loop.test.ts` or add a focused test that:
  - creates runtime with `modelInputMediaCapabilities: { supportsImages: false }`;
  - makes a tool return an image block;
  - lets the next model request happen;
  - asserts the next model request has no `image` content block and contains the neutral omission text.

- [ ] **Step 2: Add trace/log regression if existing trace helper makes it cheap**

  Extend `runtime-trace.test.ts` to assert the debug event contains counts such as `omittedImageCount: 1` and does not contain the data URL.

- [ ] **Step 3: Run core regressions**

  Run:

  ```bash
  pnpm --filter @spark/core exec vitest run tests/runtime-tool-loop.test.ts tests/runtime-trace.test.ts
  ```

  Expected: all tests pass.

---

### Task 6: Full Validation

**Files:**
- No source files expected unless previous tasks expose integration failures.

- [ ] **Step 1: Run package-focused tests**

  Run:

  ```bash
  pnpm --filter @spark/core exec vitest run tests/media-capability.test.ts tests/media-budget.test.ts tests/runtime-tool-loop.test.ts tests/runtime-trace.test.ts
  pnpm --filter @spark/adapters exec vitest run tests/model-transform.test.ts tests/model-transform-tool-media.test.ts
  pnpm --filter @spark/bootstrap exec vitest run tests/model-selection.test.ts tests/model-config.test.ts tests/runtime-config.test.ts
  ```

  Expected: all listed tests pass.

- [ ] **Step 2: Run mandatory repository checks**

  Run:

  ```bash
  pnpm typecheck
  pnpm lint
  ```

  Expected: both commands exit 0.

- [ ] **Step 3: Manual request-shape smoke test**

  Use a model config entry with explicit `supportsImages: false`, send a user image, then inspect model-io/debug trajectory. Expected provider-visible request contains the neutral text omission and no image/file media payload.

- [ ] **Step 4: Summarize residual risk**

  Final implementation summary must state:
  - media entry points remain unchanged;
  - raw session history remains unchanged;
  - provider-visible requests are sanitized only when capability is explicitly false;
  - unknown custom models keep prior behavior;
  - whether `pnpm typecheck` and `pnpm lint` passed.
