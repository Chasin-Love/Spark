# E2E SSE Capture And Replay

Goal: the desktop E2E's external model interface must be recordable first, then replayable with streaming semantics in a fully isolated environment. Plain JSON responses can keep replaying as whole bodies; `text/event-stream` must preserve the SSE events' order and relative timing.

## Artifact protocol

Network capture records keep going into `E2ENetworkCaptureArtifact.records`. When the response is SSE, a single record additionally contains:

```json
{
  "responseEvents": [
    {
      "sequence": 0,
      "offsetMs": 0,
      "byteLength": 356,
      "text": "event: message_start\ndata: {...}\n\n"
    }
  ]
}
```

- `sequence`: the SSE event order within one response.
- `offsetMs`: the relative time from the first SSE response data to when this event is fully available.
- `byteLength`: the event's UTF-8 byte count.
- `text`: the complete SSE event text, including the trailing blank-line separator.

The capture layer parses by SSE event delimiters, not by TCP chunk. Chunk boundaries are unstable, and what product semantics really cares about is the appearance order and pacing of events like `message_start`, `content_block_delta` and `message_stop`.

## Fixture protocol

A replay fixture's `response` supports two shapes:

```json
{
  "response": {
    "statusCode": 200,
    "headers": { "content-type": "text/event-stream; charset=utf-8" },
    "closeMode": "end",
    "events": [
      { "sequence": 0, "offsetMs": 0, "byteLength": 100, "text": "event: ...\n\n" }
    ],
    "body": "event: ...\n\n"
  }
}
```

- With `events`, the replay server writes the response in segments by `offsetMs`, without setting `content-length`.
- Without `events`, it keeps the old behavior, writing `body` in one shot.
- `body` may stay as a human-review and old-tool compatibility field, but automation should prefer `events`.
- `closeMode` only matters for `events` streaming replay. The default `end` means a normal EOF; `destroy` means destroying the socket after the declared events are written, to construct an SSE mid-stream abnormal disconnect. A network artifact produced by `destroy` marks that record `status="error"` and writes `replay.closeMode="destroy"`.

The fixture top level also supports an optional `maxMatches`:

```json
{
  "id": "upstream-auto-compact-retry-empty-1",
  "maxMatches": 1,
  "match": {
    "bodyIncludes": ["CRITICAL: Respond with TEXT ONLY"]
  }
}
```

`maxMatches` only affects the local replay server's matching order, expressing a test sequence like "the first N requests of this kind return A, then later fixtures match and return B". For example, an auto compact retry makes the first two summary requests return empty text and the third return a successful summary. It is not a product protocol field and never enters production requests.

The replay server also writes the matched fixture into the capture artifact:

```json
{
  "replay": {
    "fixtureId": "upstream-sse-disconnect-after-delta",
    "closeMode": "destroy"
  }
}
```

This is for debugging fixture match order and fault-injection type, not a production capture field.

Artifact write contract:

- The single data source is the replay server's in-memory records; the artifact file is just its full snapshot projection. A running test (such as `waitForUpstreamRequest`) polls that file directly and does not trigger writes.
- Each record change only marks "pending write"; a single serial write loop generates the snapshot from the latest records at write time. Multiple changes merge into one write, and an old snapshot never overwrites a newer one.
- When a mid-run write hits a Windows file-lock conflict (`EBUSY` / `EACCES` / `EPERM`), the request still replays normally, and the write loop stays "pending write" and retries with backoff until the file lands on the latest snapshot; the catch-up write does not depend on the next model request or `stop()`.
- A non-lock write error ends the current request per the original contract. `stop()` closes the listener first, then waits for the write loop to settle and does the final write; if the final write fails, it throws.

## Run modes

- `replay`: the default mode; all DeepSeek requests hit the local replay server and use fixture responses. Suitable for fully isolated Docker runs.
- `capture`: after explicitly setting `E2E_PROVIDER_HTTP_MODE=capture`, an MITM proxy is enabled, really reaching upstream and producing artifacts with `responseEvents`. Recorded artifacts become fixtures only after review.

## Docker replay

The container entry is `pnpm test:e2e:container`, scheduled by `scripts/test-desktop-e2e-container.sh`. The default network mode is `E2E_NETWORK_MODE=replay-isolated`:

```bash
E2E_NETWORK_MODE=replay-isolated \
E2E_SPEC=./test/e2e/conversation-session/context/conversation-session-compact.test.ts \
pnpm test:e2e:container
```

`replay-isolated` adds `--network none` to the test container and forces `E2E_PROVIDER_HTTP_MODE=replay`. WDIO, Electron, the app, the agent and the DeepSeek replay server then all run inside the same container, and the external model interface never leaves the network.

The DeepSeek capture/replay JSON is mounted under this run's report directory at `network-capture/`, with the default file `network-capture/upstream-provider.json`. This JSON records the app's requests to DeepSeek, the responses and the SSE `responseEvents` timeline, and serves as the basis for fixture review and later replays.

Optional modes:

- `E2E_NETWORK_MODE=replay-isolated`: default, offline replay, only in-container loopback allowed.
- `E2E_NETWORK_MODE=bridge`: uses the Docker default network, but DeepSeek still defaults to replay.
- `E2E_NETWORK_MODE=capture`: controlled online recording; the script forces `E2E_PROVIDER_HTTP_MODE=capture` and requires a real `E2E_PROVIDER_API_KEY`.

Example capture command:

```bash
E2E_NETWORK_MODE=capture \
E2E_PROVIDER_API_KEY=sk-... \
E2E_SPEC=./test/e2e/conversation-session/context/conversation-session-compact.test.ts \
pnpm test:e2e:container
```

`capture` artifacts are written to `network-capture/upstream-provider.json` and become fixtures only after review; CI and daily regression should use `replay-isolated`.
