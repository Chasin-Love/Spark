# Upstream provider E2E

`packages/desktop/test/e2e/infrastructure/smoke/upstream-provider.test.ts` is the pinned regression case for E2E upstream providers.
The provider's address, API key, and model name are all controlled by environment variables; the repo hard-codes no provider.

It writes the E2E provider through the desktop settings page, adds a primary model, returns to the workspace, selects that model, and sends a request. The default mode never touches the real network; it starts a local fixture replay server that replays previously captured real responses as HTTP content, so the pinned case reproduces stably.

## Environment variables

| Variable | Purpose | When unset |
| --- | --- | --- |
| `E2E_PROVIDER_BASE_URL` | upstream provider address | capture mode errors; replay does not need it |
| `E2E_PROVIDER_API_KEY` | upstream API key | capture mode errors; replay always uses `e2e-fixture-key` |
| `E2E_PROVIDER_MODEL` | primary model name | the replay fixture's recorded model |
| `E2E_PROVIDER_SECONDARY_MODEL` | second model name (model switching, backup provider, and similar cases) | the replay fixture's recorded model |
| `E2E_PROVIDER_PRESET` | `env` (default, the four variables above) / `glmhighspeed` / `bigmodel53` / `stagingmodel` | `env` |

- The recorded models are defined once in `packages/desktop/test/e2e/helpers/upstream-recorded-models.ts`. The product's built-in model rules match thinking levels and request shapes by model ID, and fixtures are captured against the recorded models; changing a default model requires re-recording the fixture.
- `E2E_PROVIDER_RUNTIME_BASE_URL` is the actually effective address WDIO writes for each test process (pointing at the local replay server during replay); never set it manually.
- Cases like the settings page "add provider template" verify the product's built-in templates (including DeepSeek) and are not part of E2E provider configuration.

## Default pinned replay

Just run the specified spec:

```bash
pnpm --filter @spark/desktop test:e2e -- --spec ./test/e2e/infrastructure/smoke/upstream-provider.test.ts
```

Default replay-mode behavior:

- WDIO starts a local replay server and points the E2E provider's address at it.
- The API key is forced to `e2e-fixture-key`; the local real key is never read or leaked.
- Pinned responses come from `packages/desktop/test/e2e/fixtures/upstream/provider-basic.json`.
- WDIO preseeds the primary and secondary models in an isolated HOME; the new-session state-isolation case reuses this fixture, avoiding making the provider settings page's "add model" a precondition of a conversation-area test.
- The request-capture artifact is written to `packages/desktop/.e2e-home/.spark/e2e-network-capture/upstream-provider.json`, with auth headers and token fields redacted.
- The case also verifies the UI, the request body, the thinking-depth field, and that context consumption equals the usage of the fixture's real response.

This case is a "capture once, replay pinned" regression: the fixture content comes from real upstream requests, but default execution no longer depends on account balance, upstream rate limits, or live model availability.

## Capturing real data

To refresh a fixture, explicitly switch to capture mode and provide the upstream address, key, and model through environment variables. When refreshing an existing fixture, the model must match the recorded model:

```bash
E2E_PROVIDER_HTTP_MODE=capture \
E2E_PROVIDER_BASE_URL=https://<provider-host>/anthropic \
E2E_PROVIDER_API_KEY=... \
E2E_PROVIDER_MODEL=<model-id> \
pnpm --filter @spark/desktop test:e2e -- --spec ./test/e2e/infrastructure/smoke/upstream-provider.test.ts
```

Capture mode starts a transparent MITM capture proxy on the local machine:

- The provider endpoint stays the real address; performance samples recommend the `glmhighspeed` preset by default.
- The proxy only forwards and captures, never synthesizing model responses.
- The CA is generated only under `packages/desktop/.e2e-home/.spark/e2e-network-capture/ca`, never written into the system certificate store.
- WDIO injects `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE` into the e2e process tree.
- The capture artifact is written to `packages/desktop/.e2e-home/.spark/e2e-network-capture/upstream-provider.json`.
- The artifact additionally records `responseChunkTimeline`, keeping each response chunk's relative time and bytes, for later replay at the real SSE pace.

After capturing, organize the redacted responses into a single-case fixture. The pinned case does not directly depend on the latest live response; dynamic network regressions get separate names and explicit runs.

## Capturing long streaming performance samples

Default replay still uses the fixture recorded in the repo, so the pinned provider regression never touches the real network. To record a long Markdown streaming performance sample, explicitly set
`E2E_PROVIDER_PRESET=glmhighspeed`. That preset uses
`https://open.bigmodel.cn/api/anthropic` and the model `glm-5.1-highspeed`.
The GLM highspeed preset does not select a thinking depth by default and does not assert thinking fields; recorded-fixture replay and the `env` preset select and assert `high` by default.

```bash
E2E_PROVIDER_HTTP_MODE=capture \
E2E_PROVIDER_PRESET=glmhighspeed \
GLM_HIGHSPEED_E2E_API_KEY=... \
E2E_PROVIDER_PROMPT='输出一篇很长的 Markdown，包含多级标题、列表和代码块，末尾写 PERF_TRACE_DONE' \
E2E_PROVIDER_EXPECT_REPLY_TEXT=PERF_TRACE_DONE \
pnpm --filter @spark/desktop test:e2e -- --spec ./test/e2e/infrastructure/smoke/upstream-provider.test.ts
```

To later replay a custom fixture or capture artifact:

```bash
E2E_PROVIDER_PRESET=glmhighspeed \
E2E_PROVIDER_REPLAY_FIXTURE_PATH=/absolute/path/to/upstream-provider.json \
pnpm --filter @spark/desktop test:e2e -- --spec ./test/e2e/infrastructure/smoke/upstream-provider.test.ts
```

When the replay fixture carries `response.chunks`, or a capture artifact with `responseChunkTimeline` is used directly,
the local replay server streams the response back at the original chunk offsets instead of returning the full body at once.

## Local configuration

Only capture mode and the real-provider smoke need a real address and key; the repo provides no defaults.
WDIO reads `packages/desktop/.env.e2e.local` then the root `.env.e2e.local` in order; values passed explicitly in the shell win.
The root `.env.e2e.local.example` only lists variable names with empty values and is not read as a fallback. Write into a locally ignored file instead:

```bash
cp .env.e2e.local.example .env.e2e.local
```

Then fill in the address, key, and model in `.env.e2e.local`. GLM highspeed recording reads
`GLM_HIGHSPEED_E2E_API_KEY` first, and also accepts `BIGMODEL_API_KEY` / `ZHIPUAI_API_KEY`.

`*.local` marks private local configuration, suitable for a long-term personal API key, and is already `.gitignore`d; never write a real key into the committable `.env.e2e`.
