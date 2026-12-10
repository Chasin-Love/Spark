# LLM API Stream Capture Replay

## Background

Streaming performance problems cannot be reproduced from the final Markdown text alone. In the real chain, the provider SSE chunk count, chunk
spacing, agent/protocol merging, renderer IPC, UI chunk batching, Markdown rendering, and animation all affect CPU.
Saving only the full response body and replaying it in one shot changes the communication rhythm and cannot reliably reproduce renderer-layer pressure.

## Goals

- e2e capture keeps reaching the real provider through the local MITM proxy.
- The capture artifact records the response chunk timeline alongside the request/response previews.
- The replay server can stream the response back along the chunk timeline, preserving the first-chunk latency and later chunk spacing.
- DeepSeek provider e2e keeps its default pinned replay behavior; performance sampling can override the prompt and replay fixture via environment variables.

## Non-goals

- No recording or replay of renderer IPC, Spark Protocol events, or UI store mutations.
- Real API keys or auth headers are never written into artifacts.
- No cross-provider generic semantic parsing; this stage only preserves HTTP/SSE response timing fidelity at the e2e network layer.

## Artifact extension

`E2ENetworkCaptureRecord` gains optional fields:

- `responseChunkTimeline`: the list of response body chunks.
- `responseChunkTimelineTruncated`: set to `true` when the chunk timeline hits the local size cap.

Each chunk contains:

- `offsetMs`: milliseconds from the request entering the capture proxy to this chunk arriving at the proxy.
- `byteLength`: the original chunk's byte count.
- `base64`: the chunk bytes recorded into the artifact.

`responseTextPreview` still serves human viewing and the existing usage parsing; performance replay prefers
`responseChunkTimeline`。

## Replay semantics

When the replay fixture's `response.chunks` exists:

- The replay server does not write `content-length`, letting Node stream it as a chunked response.
- The first chunk is written out after waiting its `offsetMs`.
- Later chunks are written out after waiting the difference between adjacent `offsetMs` values.
- `response.body` is still kept as the complete response text for reports and legacy assertions.

Old fixtures without `response.chunks` keep returning `response.body` in one shot.

## Usage

Capturing a real GLM highspeed response:

```bash
E2E_PROVIDER_HTTP_MODE=capture \
E2E_PROVIDER_PRESET=glmhighspeed \
GLM_HIGHSPEED_E2E_API_KEY=... \
E2E_PROVIDER_PROMPT='输出一篇很长的 Markdown，末尾包含 PERF_TRACE_DONE' \
E2E_PROVIDER_EXPECT_REPLY_TEXT=PERF_TRACE_DONE \
pnpm --filter @spark/desktop test:e2e -- --spec ./test/e2e/infrastructure/smoke/upstream-provider.test.ts
```

The `glmhighspeed` preset uses the Anthropic-compatible endpoint
`https://open.bigmodel.cn/api/anthropic` and the model `glm-5.1-highspeed`. Capture mode still defaults to DeepSeek v4 flash when no provider preset
is explicitly given; only an explicit setting
`E2E_PROVIDER_PRESET=glmhighspeed` / `LLM_E2E_PROVIDER_PRESET=glmhighspeed`
switches to GLM highspeed. The GLM highspeed preset does not force a thinking depth by default; to override, explicitly set
`E2E_PROVIDER_THOUGHT_LEVEL`。

Capture artifacts are written by default to:

```text
packages/desktop/.e2e-home/.spark/e2e-network-capture/upstream-provider.json
```

Replaying a custom fixture or capture-derived fixture later:

```bash
E2E_PROVIDER_PRESET=glmhighspeed \
E2E_PROVIDER_REPLAY_FIXTURE_PATH=/absolute/path/to/replay-fixture-or-capture.json \
pnpm --filter @spark/desktop test:e2e -- --spec ./test/e2e/infrastructure/smoke/upstream-provider.test.ts
```

## Risks and boundaries

- Response chunk timing is a network-layer observation and cannot represent the provider's internal token generation time.
- Capture artifacts may contain large response bodies; they are only kept in the local e2e artifact directory and never committed.
- If a response exceeds the chunk timeline cap, the artifact is marked truncated; such records cannot be used for full streaming replay.
