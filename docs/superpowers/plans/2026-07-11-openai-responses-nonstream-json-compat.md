# OpenAI Responses Non-stream JSON Compatibility Implementation Plan

> 2026-07-15 superseded note: this doc records the implementation process completed at that time; the "compact pinned non-stream" part is
> a historical baseline and is no longer the current transport contract. The JSON compatibility implementation is kept and is reused by
> `2026-07-15-compact-stream-first-nonstream-fallback.md` as the HTTP fallback leg.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let third-party OpenAI Responses providers that omit the message `id` and the output_text `annotations` in non-streaming JSON still complete compact, while keeping the main-session SSE, the compact non-stream and other protocols unchanged.

**Architecture:** Add an independent Responses JSON fetch compat layer in the adapter, composed only into the explicit `provider.responses` factory with `providerKind === "openai"`. The compat layer fills only the two proven-missing fields; the shared business-error fetch, Chat Completions, Anthropic, Gateway and the retry lifecycle stay unchanged.

**Tech Stack:** TypeScript、Vitest、AI SDK `@ai-sdk/openai`、Node HTTP fake server、Spark compact E2E harness。

## Global Constraints

- The protocol criterion uses only Spark `providerKind === "openai"` and the AI SDK `provider.responses` factory; it does not check URL, method, model name, provider name or baseURL.
- Fill only `message.id === undefined` and `output_text.annotations === undefined`; other schema issues are out of scope this time.
- A missing message ID is generated with Node `node:crypto.randomUUID()` as `msg_<UUIDv4>`; no UUID dependency or collision resolver is added.
- Do not modify the compact non-streaming call, do not do a stream fallback, and add no request, retry, model-io, telemetry or protocol event.
- `createProviderBusinessErrorFetch()` keeps being responsible only for the shared network proxy and business error recognition.
- Use a fake API key and a local fake server; do not call a real provider.
- Production code strictly follows RED → GREEN; first prove the current AI SDK fails on the real adapter chain.

---

### Task 1: Adapter Responses Compat Layer TDD

**Files:**

- Create: `apps/spark-cli/packages/adapters/tests/openai-responses-json-compat.test.ts`
- Create: `apps/spark-cli/packages/adapters/src/model/openai-responses-json-compat.ts`
- Modify: `apps/spark-cli/packages/adapters/src/model/registry.ts`

**Interfaces:**

- Consumes: `ProviderFetch = typeof globalThis.fetch`、`AiSdkModelRegistry`、`AiSdkModelAdapter.generateText()`。
- Produces: `createOpenAIResponsesJsonCompatFetch(baseFetch: ProviderFetch): ProviderFetch`。
- Produces: `normalizeOpenAIResponsesJson(value: unknown): Record<string, unknown> | undefined`; `undefined` means the body is unchanged.

- [x] **Step 1: Write the real adapter chain failing test**

First only add the integration test, without referencing the not-yet-existing compat module. The local HTTP server returns for `/responses`:

```ts
{
  id: "resp_compact",
  model: "gpt-5.5-e2e",
  output: [
    {
      type: "message",
      role: "assistant",
      content: [
        {
          type: "output_text",
          text: "RESPONSES_COMPACT_SUMMARY_MARKER",
        },
      ],
    },
  ],
  usage: { input_tokens: 1, output_tokens: 1 },
}
```

The test sends the request through the real path below:

```ts
const registry = new AiSdkModelRegistry({
  env: {},
  providers: {
    responses: {
      kind: "openai",
      apiKey: "sk-e2e-fake",
      baseURL,
    },
  },
});
const adapter = new AiSdkModelAdapter({
  registry,
  retry: { maxAttempts: 1 },
});

const result = await adapter.generateText({
  model: "responses/gpt-5.5-e2e",
  messages: [{ role: "user", content: "compact" }],
});

expect(result.text).toBe("RESPONSES_COMPACT_SUMMARY_MARKER");
expect(requests).toHaveLength(1);
expect(requests[0]?.url).toBe("/responses");
```

- [x] **Step 2: Run RED**

Run:

```bash
pnpm --dir apps/spark-cli exec vitest run packages/adapters/tests/openai-responses-json-compat.test.ts
```

Expected: FAIL with adapter `Model request failed.`; cause is `AI_APICallError: Invalid JSON response`, with validation issues pointing at `output[0].id` and `output[0].content[0].annotations`. It must not be a server, path or API key error.

- [x] **Step 3: Add compat-layer boundary tests in the same test file**

After RED is confirmed, add the following assertions for the target interface:

```ts
expect(
  normalizeOpenAIResponsesJson(missingFieldsBody),
).toMatchObject({
  output: [
    {
      id: expect.stringMatching(
        /^msg_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
      ),
      content: [{ annotations: [] }],
    },
  ],
});

expect(normalizeOpenAIResponsesJson(validBody)).toBeUndefined();
```

The fetch wrapper must also prove: valid JSON, SSE, non-2xx and invalid JSON return the original `Response` instance; when rewriting, keep the status, statusText and ordinary headers, and delete `content-length` and `content-encoding`.

- [x] **Step 4: Implement the minimal compat layer**

```ts
type ProviderFetch = typeof globalThis.fetch;

export function createOpenAIResponsesJsonCompatFetch(
  baseFetch: ProviderFetch,
): ProviderFetch {
  return async (input, init) => {
    const response = await baseFetch(input, init);
    if (!response.ok || isEventStream(response)) return response;

    const body = await parseResponseJsonObject(response);
    if (!body) return response;
    const normalized = normalizeOpenAIResponsesJson(body);
    if (!normalized) return response;

    const headers = new Headers(response.headers);
    headers.delete("content-length");
    headers.delete("content-encoding");
    return new Response(JSON.stringify(normalized), {
      headers,
      status: response.status,
      statusText: response.statusText,
    });
  };
}
```

Normalization only walks the message items in `output`: when the top-level `response.id` is a non-empty string, fill a missing message ID with `msg_<UUIDv4>` using Node `node:crypto.randomUUID()`; when output_text misses annotations, fill `[]`. Use shallow copies and build the compat contract only for the two confirmed missing fields; other schema issues are out of scope this time.

- [x] **Step 5: Compose only in the explicit Responses factory**

```ts
case "openai": {
  const provider = createOpenAI({
    apiKey,
    baseURL: providerConfig.baseURL,
    fetch: createOpenAIResponsesJsonCompatFetch(fetch),
    headers,
  });
  return provider.responses as LanguageModelFactory;
}
```

Other factory branches are not modified. Add an OpenAI-compatible fake server comparison test, asserting it still requests `/chat/completions` and succeeds.

- [x] **Step 6: Run GREEN and adapter-adjacent regression**

Run:

```bash
pnpm --dir apps/spark-cli exec vitest run \
  packages/adapters/tests/openai-responses-json-compat.test.ts \
  packages/adapters/tests/registry.test.ts
pnpm --dir apps/spark-cli --filter @spark/adapters typecheck
pnpm --dir apps/spark-cli --filter @spark/adapters lint
```

Expected: both test files, adapter typecheck and targeted lint of changed files pass; if the package-level lint hits an existing baseline in unchanged files, record it honestly in Task 3.

### Task 2: Record F08 Supplementary Evidence and Add the Fake Responses Compact E2E

**Files:**

- Modify: `docs/conversation-session-case-catalog.md`
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Modify: `apps/spark-cli/e2e/compact-microcompact/constants.mjs`
- Modify: `apps/spark-cli/e2e/compact-microcompact/suite-cases.mjs`
- Modify: `apps/spark-cli/e2e/compact-microcompact/case-utils.mjs`
- Modify: `apps/spark-cli/e2e/compact-microcompact/run.mjs`
- Modify: `apps/spark-cli/e2e/compact-microcompact/scripted-provider.mjs`
- Modify: `apps/spark-cli/e2e/compact-microcompact/README.md`
- Create: `apps/spark-cli/e2e/compact-microcompact/case-openai-responses-compact.mjs`

**Interfaces:**

- Consumes: `startScriptedProvider()`、`writeProviderConfig()`、`createApp()`、`compactBoundaries()`。
- Produces: fake case `openai-responses-compact`, as provider compatibility supplementary evidence of the existing F08.
- Extends: the scripted handler may optionally return `{ bodyText: string, headers: Record<string, string>, status?: number }`; the existing `{ body, status? }` stays compatible.
- Produces: dry-run keeps the existing top-level `model/baseURL`, and suite results keep the existing top-level `model`; a single case
  may override the top-level values with a case-local model, and a mixed suite expresses exceptions through the optional `model` of the concrete case.

- [x] **Step 1: Update the confirmed NL→E2E boundary**

Missing Responses fields are a provider input variant of the F08 manual compact success, and add no new conversation product state. The catalog
records the compatibility boundary under the F08 group, and the F08 note of the coverage matrix directly references
`apps/spark-cli/e2e/compact-microcompact/case-openai-responses-compact.mjs` as supplementary evidence.
Do not add an F10, an automation abbreviation, product statistics or a generic coverage audit rule; also do not extend malformed JSON,
manual/auto, remote or provider-name permutations.

- [x] **Step 2: Let the existing fake server support raw SSE**

`scripted-provider.mjs` chooses body and headers by the handler output:

```js
const responseBody = scripted.bodyText ?? JSON.stringify(scripted.body);
const responseHeaders = scripted.headers ?? { "content-type": "application/json" };

response.writeHead(scripted.status ?? 200, responseHeaders);
response.end(responseBody);
```

The capture also saves the actual responseBody/responseHeaders. Existing JSON handler behavior must not change.

- [x] **Step 3: Allow case-local Responses provider config**

`writeProviderConfig()` uses:

```js
kind: input.kind ?? "openai-compatible",
options: {
  ...(input.apiKey ? { apiKey: input.apiKey } : {}),
  apiKeyRequired: input.apiKeyRequired ?? true,
  baseURL: input.baseURL,
},
```

Existing fake cases keep the default `openai-compatible`; the new case explicitly passes `kind: "openai"` and `apiKey: "sk-e2e-fake"`.

- [x] **Step 4: Add the main SSE + compact JSON scenario**

The main turn returns the following minimal Responses SSE, each frame separated by a blank line:

```text
data: {"type":"response.created","response":{"id":"resp-main-1","created_at":1,"model":"gpt-5.5-e2e","service_tier":null}}

data: {"type":"response.output_item.added","output_index":0,"item":{"type":"message","id":"msg-main-1","phase":"final_answer"}}

data: {"type":"response.output_text.delta","item_id":"msg-main-1","delta":"RESPONSES_COMPACT_SETUP_ACK"}

data: {"type":"response.output_item.done","output_index":0,"item":{"type":"message","id":"msg-main-1","phase":"final_answer"}}

data: {"type":"response.completed","response":{"incomplete_details":null,"usage":{"input_tokens":10,"input_tokens_details":{"cached_tokens":0},"output_tokens":1,"output_tokens_details":{"reasoning_tokens":0}},"service_tier":null}}

data: [DONE]
```

The output text of the compact non-streaming response is fixed as:

```text
<analysis>compat e2e</analysis><summary>RESPONSES_COMPACT_SUMMARY_MARKER: compact succeeded.</summary>
```

This response omits only the two confirmed fields. The case asserts:

- every model request pathname is `/responses`, with no `/chat/completions`;
- the main request has `stream === true` and successfully returns the setup marker;
- the compact request has `stream !== true`, and the raw capture response indeed lacks the two fields;
- there is only one compact provider request;
- the `CompactBoundary` is manual/standalone/user-requested;
- the compact `ModelComplete` content contains the summary marker, and the final response is `Compacted`.

- [x] **Step 5: Register the fake case and update the run instructions**

Add `openai-responses-compact` to `CASE_NAMES`, `FAKE_CASE_NAMES` and `suite-cases.mjs`; add to the README:

```bash
pnpm --filter zcode-cli exec tsx ../../apps/spark-cli/e2e/compact-microcompact/run.mjs \
  --case=openai-responses-compact
```

- [x] **Step 6: Build and run the targeted E2E**

Run:

```bash
pnpm --dir apps/spark-cli build
pnpm --filter zcode-cli exec tsx \
  ../../apps/spark-cli/e2e/compact-microcompact/run.mjs \
  --case=openai-responses-compact
pnpm audit:conversation-session-coverage
```

Expected: case status `passed`, and captured provider requests prove both main SSE and compact non-stream; the coverage audit passes.
The coverage audit must keep the original product/covered statistics, and the generated docs keep `0 stale, 0 missing`.

### Task 3: Full Verification and Doc Consistency

**Files:**

- Modify: `docs/superpowers/specs/2026-07-11-openai-responses-nonstream-json-compat-design.md`
- Create: `docs/superpowers/plans/2026-07-11-openai-responses-nonstream-json-compat.md`
- Verify only: the production code and test files of Task 1 and Task 2.

**Interfaces:**

- Consumes: the passing adapter tests and the `openai-responses-compact` fake E2E.
- Produces: a spec/plan consistent with the typed factory criterion and static gate results.

- [x] **Step 1: Self-check that the spec/plan no longer uses URL criteria**

Run (only checks the production implementation; E2E assertions on the actual wire pathname are not a protocol criterion):

```bash
if rg -n 'pathname|endsWith\(.*/responses|request\.method' \
  apps/spark-cli/packages/adapters/src/model/openai-responses-json-compat.ts; then
  exit 1
fi
```

Expected: no output and exit code 0; the production compat layer has no URL/method guard.

- [x] **Step 2: Run the static gates the repo requires**

Run:

```bash
pnpm --dir apps/spark-cli typecheck
pnpm --dir apps/spark-cli lint
pnpm typecheck
pnpm lint
git diff --check
```

Expected: all commands exit with 0; if there are baseline failures unrelated to this change, keep the full output and distinguish them clearly, and do not claim a pass.

Execution result: both typechecks, repo-root lint, CLI build, targeted lint/syntax/format of changed files and
`git diff --check` pass; the full CLI lint is still blocked by existing `max-lines`-type rule failures in unchanged files,
which were not cleaned up in this task.

- [x] **Step 3: Review the final diff**

Confirm:

- the shared `createProviderBusinessErrorFetch()` has no Responses normalization code;
- `openai` explicitly returns `provider.responses`, and other factories are unchanged;
- there is no URL/provider/model allowlist, stream fallback, extra retry or model-io;
- the E2E is only provider supplementary evidence of F08, adding no product case and widening no remote/auto/malformed-JSON coverage claim;
- the workspace has no unrelated changes.
