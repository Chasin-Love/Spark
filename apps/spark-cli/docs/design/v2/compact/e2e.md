# Compact E2E Harness

## Goal

Compact needs a set of E2E tests that can be run manually and scheduled, to verify that it holds not only in a mock runtime but also across the real provider adapter, tool loop, message projection, compact boundary and session event chain.

This E2E set does not enter the default `npm test`, because real-model cases need the external network, a real API key and model cost. Default CI keeps running mock/unit/integration; real-model E2E is triggered by developers locally, nightly or manually before release. Error paths that are hard to induce stably with a real provider use a local scripted OpenAI-compatible provider inside Docker, still going through the real Spark app, provider adapter and runtime chain.

A real-provider case starts an OpenAI-compatible capture proxy in the same process. The provider `baseURL` in the Spark temporary config points to `127.0.0.1` inside the container, and the proxy records the request/response payload before forwarding to the real upstream. A scripted provider case has the in-container HTTP server generate OpenAI-compatible responses directly, and records the same shape of capture. This way the capture capability comes with the Docker E2E and does not depend on Proxyman, mitmproxy or tcpdump installed on the host.

## Case Matrix

### microcompact

The fixture builds a temporary workspace containing a Node emitter script. The runner uses `deepseek/deepseek-v4-flash` and prompts the model that it must call `Bash` twice:

- `node scripts/emit-alpha.mjs`
- `node scripts/emit-beta.mjs`

The two scripts write a temporary marker file and print a large stdout with different sentinels. This is closer than a pure `Read` to the read/write tool pressure of a real coding agent in Docker, and does not modify the repo itself.

The Runtime enables local microcompact by test injection:

- `microcompact.enabled = true`
- `thresholdTokens = 1`
- `keepRecentToolResults = 1`
- `compactableToolNames = ["Bash"]`
- The full auto compact threshold is set higher, to avoid mixing summary compact into the E2E

Acceptance:

- capture records at least one provider `/chat/completions` request.
- At least two `ToolCallResult`s happen.
- At least one `microcompact_boundary` happens.
- No full `compact_boundary` happens.
- The context of the last `model_request` contains the microcompact placeholder.
- The last `model_request` keeps only the original sentinel of the most recent of the two Bash results.
- The final assistant response contains the fixed completion marker.

### manual-full-compact

The real model first runs two ordinary text turns, then `/compact`, and finally continues one more round of conversation. The acceptance focus is not verbatim checking of the summary, but checking the structured boundary of full compact:

- A `compact_boundary` is produced.
- `trigger = manual`，`phase = standalone_turn`。
- The summary model request has `querySource = compact` and `toolCount = 0`.
- The user's custom compact instruction enters the summary request.
- The next round's provider-visible context after compact contains the post-compact continuation summary.

### auto-full-compact

The real model runs one large-stdout `Bash`, the runtime configures a very low auto compact threshold and disables microcompact, ensuring that full compact triggers before the next model step after the tool result returns. Acceptance:

- At least one `ToolCallResult`.
- A `compact_boundary` is produced.
- `trigger = auto`，`phase = mid_turn`。
- The final response contains the fixed completion marker.

### compact-ptl-retry

The scripted provider in Docker returns an OpenAI-compatible `context_length_exceeded` on the first compact summary request, and returns a summary on the second. Acceptance:

- The compact request appears at least twice.
- The second request carries `compactPromptTooLongRetry = 1`.
- The same compact case in capture has a 400 and a 200.
- A standard `compact_boundary` is still produced in the end.

### reactive-compact

The scripted provider in Docker returns `context_length_exceeded` on the main request of an ordinary turn, and the runtime triggers reactive compact and replays this round's request. Acceptance:

- A `compact_boundary` is produced.
- `trigger = reactive`，`phase = reactive`，`compactReason = provider_overflow`。
- capture contains the 400 overflow of the main request.
- After the retry the final response contains the fixed completion marker.

## Artifact Layout

Scheduled tasks should use the top-level `result.json` as the machine-judgment entry:

```text
result.json
capture.json
events.json
cases/
  microcompact/
    capture.json
    events.json
    result.json
  manual-full-compact/
    capture.json
    events.json
    result.json
  ...
```

The top-level `result.json` only stores the suite/case summary; the full provider capture and runtime events of each case are placed under `cases/<case>/`. The top-level `capture.json` and `events.json` are index files, making it easy for a scheduled task to find each case's log path when uploading or archiving.

## Planned Items Not Yet in the Passing E2E

`session memory compact`, `partial compact` and automatic recovery of recent files after compact are still follow-up capabilities explicitly in the plan and must not be disguised as passing scheduled cases. The current scheduled suite only covers the first batch of implemented main paths: manual full compact, auto compact, PTL retry, reactive compact and provider-neutral local microcompact. When these capabilities land, this spec must be extended first, and then a passing E2E added.

## Configuration Boundary

The E2E uses the existing `SPARK_API_KEY` as the API key fallback and adds no new `FORGE_` environment variable. The DeepSeek base URL and model id are written in the runner/config fixture by default, and can also be overridden through runner CLI arguments; these overrides only affect the E2E process and do not enter the product config layer. The scripted provider case uses a temporary fake provider config with `apiKeyRequired = false` and does not read the real API key.

The Docker runner uses the repo root as the build context and runs `pnpm install`, `pnpm build` and the E2E runner inside the container. The default base image is `node:24.14-alpine`, and it can also be overridden by a Docker build arg with a local image or an enterprise image source; the npm registry is likewise overridden only through a Docker build arg, to avoid adding product environment variables. The `@mbears` scope goes back to the official npm registry by default, to prevent a generic mirror from not having synced the scoped package. The image can install system CAs through `INSTALL_CA_CERTIFICATES=true`; if the current network or provider needs a root certificate the host additionally trusts, mount the CA file through the standard Node `NODE_EXTRA_CA_CERTS` when running the container, without turning off TLS verification. The container only receives the necessary API key and does not mount the user home directory or the global Spark config.
