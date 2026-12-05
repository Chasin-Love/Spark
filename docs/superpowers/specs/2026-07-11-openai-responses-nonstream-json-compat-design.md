# OpenAI Responses non-stream JSON minimal compatibility design

> 2026-07-15 update: this document's JSON normalizer and provider boundary remain valid; the "compact is fixed non-stream" contract has been
> superseded by [Compact Stream-first → Non-stream Fallback design](./2026-07-15-compact-stream-first-nonstream-fallback-design.md).
> The compatibility layer now serves the HTTP fallback leg after compact streaming fails. The original design background is kept below,
> and its description of fixed non-stream reflects only the 2026-07-11 implementation baseline.

## Background and root cause

Some third-party OpenAI Responses services return SSE events in streaming requests that the AI SDK accepts, but in non-stream
JSON responses they omit fields the official Responses structure requires:

- the `id` is omitted when `output[].type === "message"`;
- `annotations` is omitted when `output[].content[].type === "output_text"`.

Spark's main conversation uses streaming requests by default, while compact is fixed to call `modelAdapter.generateText()`. So the same
provider/model can complete the main conversation normally, yet after compact's HTTP 200 response enters
`OpenAIResponsesLanguageModel.doGenerate()`, the AI SDK rejects it with `Invalid JSON response`.

The `@ai-sdk/openai` actually used in the current workspace still requires those two fields in the non-stream Responses schema.
This is not a request parameter, auth, network or compact prompt problem; the third-party Responses non-stream body is incomplete.

## Goals

Without changing the compact non-stream contract, modifying the AI SDK, or affecting other protocols, let confirmed missing-field
Responses JSON pass AI SDK validation and return text.

## Compatibility boundary

Add a standalone OpenAI Responses JSON fetch compat layer, composed only in the adapter registry's
`providerKind === "openai"` factory branch:

```ts
const providerFetch = createProviderBusinessErrorFetch(...);

createOpenAI({
  ...,
  fetch: createOpenAIResponsesJsonCompatFetch(providerFetch),
}).responses;
```

`createProviderBusinessErrorFetch()` keeps being responsible only for the network proxy and business error recognition shared by all providers.
Responses body compatibility must not go into that shared fetch, nor into the `anthropic`, `gateway` or
`openai-compatible` factory。

Spark's provider type contract already maps `providerKind === "openai"` uniquely to
`apiFormat === "openai-responses"`. The registry must explicitly return the AI SDK's `provider.responses`
factory, so the factory composition itself is the protocol criterion; the compat layer must not guess the protocol
again through the request URL, method, model name or baseURL.

The compat layer handles only responses returned by that Responses factory that also meet all of these conditions:

1. The HTTP status is 2xx;
2. The response is not `text/event-stream`;
3. The body is a parseable JSON object, and `output` is an array.

When any condition is not met, return the original `Response`.

## Minimal normalization rules

Normalize only the two missing fields confirmed by historical logs and the current AI SDK minimal reproduction:

1. For an output item with `type === "message"` and `id === undefined`:
   - Fill the ID only when the top-level `response.id` is a non-empty string;
   - Fill it as `msg_<UUIDv4>` using Node `node:crypto`'s `randomUUID()`, avoiding reuse of the predictable namespace of an ID the provider
     already returned; no new UUID dependency or collision resolver is added.
2. For a content item of the above message with `type === "output_text"` and `annotations === undefined`,
   fill `annotations: []`.

The following inputs are outside this normalization and keep going to AI SDK validation:

- Schema problems other than the two missing fields above;
- Non-message output items;
- Non-output_text content items;
- A message ID missing when the top-level `response.id` is invalid;
- Invalid JSON, error responses and SSE.

Rebuild the `Response` only when normalization actually happened. When rebuilding, keep status, statusText and the other headers, and delete
the now-invalid `content-length` and `content-encoding`. A valid Responses response must return the original
`Response` instance.

## Explicitly not done

- Do not change compact to `streamText()`; keep its non-stream request contract.
- Do not fall back to a streaming retry after a non-stream failure, to avoid duplicate requests, duplicate billing and potential side effects.
- Do not modify, fork or loosen the AI SDK schema.
- Do not fill IDs for all output items, and do not accommodate other missing fields that have not been observed.
- Do not build a list from model names, provider names or baseURL.
- Do not infer the Responses protocol from the URL pathname or HTTP method.
- Do not modify Chat Completions, Anthropic, Gateway, reasoning policy or the request payload.
- Do not add model-io, prompt-trajectory, telemetry fields or protocol events.

## Error and diagnostics contract

When the compat layer cannot parse or the minimal rules are not met, it must return the original response, letting the AI SDK keep the existing
`AI_APICallError: Invalid JSON response` and the specific validation issues. It must not swallow errors, rewrite them into empty text, or
trigger extra retries.

## Verification scope

### Unit and integration tests

- Pure normalizer: when a message `id` and an output_text `annotations` are missing, fill only those two fields,
  and the message ID matches `msg_<UUIDv4>`;
- Valid Responses JSON returns the original Response with the body unchanged;
- Unknown output items are not modified;
- SSE and non-2xx responses stay as they are;
- Using a fake API key and a local fake HTTP server, really going through
  `AiSdkModelRegistry -> AiSdkModelAdapter.generateText -> @ai-sdk/openai doGenerate`, prove that the historical missing-field
  JSON finally returns the compact summary text;
- A registry integration test proves `openai` explicitly selects the Responses factory, and uses the closest neighbor,
  OpenAI-compatible Chat Completions, as a negative control, proving its response body does not enter the compat layer;
  the mutually exclusive factory branches for Anthropic and Gateway stay unchanged.

### E2E

Add a case-local fake Responses server scenario:

1. The main conversation returns valid SSE with `stream: true` and succeeds;
2. `/compact` sends a non-stream `/responses` request;
3. The fake server's non-stream JSON deliberately omits the message `id` and the output_text `annotations`;
4. compact finally publishes a completed boundary and keeps the summary marker;
5. A packet capture proves the provider's raw response really lacks the fields, and that no Chat Completions endpoint was requested.

The test uses only a fake API key and a local server, with no dependency on a real provider.

This scenario is supplementary provider-compatibility evidence for the existing manual compact success product state F08, and does not add a standalone
conversation product case, automation shorthand or coverage audit rule, nor change the product case statistics.

When extending the compact harness, keep the existing artifact contract: the dry-run's top-level `model` and `baseURL`, and the suite
result's top-level `model`, continue to exist. When a scenario with a case-local model runs alone, the top-level `model` may use
that scenario's exact value; multiple cases still keep the original default model, and the specific case's `model` field expresses the exception.
Case registry resolution must sit inside the suite's unified `try/finally`, ensuring a registry exception still enters the failure persistence and
the existing diagnostics directory retention policy.

## Acceptance criteria

- The historical missing-field minimal reproduction under the current AI SDK goes from failing to succeeding;
- compact still sends a non-stream Responses request;
- Main conversation SSE behavior is unchanged;
- Request and response bytes of other provider kinds and protocols are unchanged;
- No extra requests or retries are produced;
- Related tests, `pnpm typecheck` and `pnpm lint` pass.
