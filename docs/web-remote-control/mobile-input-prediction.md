# Phone remote-control input prediction (ghost hint)

The phone remote-control input box shows a gray predicted text (ghost hint) at the right moment, and the user taps once to adopt it. This document defines the Host (desktop / CLI) side read-only query, wire format, capability detection and switch. The phone side (KMP) implements per this document, and has its own feature flag.

## Chain

```text
phone SparkAgentServiceClient.invoke("conversationInputPredictionV4", target, params)
  → desktop IForgeAgentService.conversationInputPredictionV4（packages/services）
      switch off → return unavailable directly, no forwarding
      switch on → getReadOnlyClient(existing-only), no runtime launch for prediction
  → CLI v4/conversation/inputPrediction（apps/spark-cli/packages/bootstrap）
      ConversationInputPredictionHandler：same-session replacement, LRU cache, degradation
  → core input-prediction-sidecar：context assembly, prompt, parsing, post-filtering, decision
  → app.generateWorkspaceText(querySource = "input_prediction")：auxiliary tier, one non-streaming call
```

This is a read-only, stateless query; it changes no session state and does no CAS. One prediction appends two events, ModelRequest/ModelComplete, to the session event log, same as title generation. It does not enter the conversation transcript.

## Wire format

Method: `v4/conversation/inputPrediction`, i.e. `V4_METHODS.conversationInputPrediction`. The phone-side service method name is `conversationInputPredictionV4`. The schema is defined in `packages/shared/src/forge-protocol-v4/input-prediction/contract.ts` (architecture-registered as managed module `remote-input-prediction`, see `CONTRACT.md` in the same directory).

### Request

The request the phone sends to the service adds the following fields on top of `ForgeAgentSessionTarget` (workspacePath etc.):

| Field       | Type          | Required | Description                                                                                |
| ----------- | ------------- | ---- | ------------------------------------------------------------------------------------------ |
| `sessionId` | string (>=1)  | yes  | session id                                                                                     |
| `revision`  | int >= 0      | yes  | the session revision the phone currently sees; participates in the cache key                     |
| `draft`     | string <= 4000 | no   | the input box's current draft. Absent or pure whitespace means predicting the next full input; non-empty means continuing the draft; truncate on the phone side first if too long |
| `requestId` | string 1..128 | no   | phone-generated request id, echoed verbatim                                                    |

The CLI-side params use a strict schema; extra fields are rejected.

### Response

```jsonc
{
  "decision": "show", // see the table below
  "candidates": [{ "text": " 再跑一遍测试", "confidence": 0.9 }], // 0..3 items, descending by confidence
  "topConfidence": 0.9, // 0..1; 0 when there are no candidates
  "requestId": "r-42", // returned only when the request carried it
}
```

- `candidates[].text` is **the text appended after the draft**. When the draft is empty, it is the whole input.
  - Length is 1..40 UTF-16 code units, single line.
  - Cannot be pure whitespace.
  - **No trim**: for example an English continuation may start with a space. The phone concatenates it directly as `draft + text`.
- `decision` values:

| decision                   | Meaning                                                                                     | Phone behavior               |
| -------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------- |
| `show`                     | top candidate confidence >= 0.8                                                             | show `candidates[0]`         |
| `suppress_below_threshold` | has candidates but confidence insufficient, or model output unparseable                     | do not show                  |
| `suppress_no_context`      | insufficient context: session not in CLI memory, or not enough real user-input turns (>=2 turns without a draft, >=1 with a draft) | do not show                  |
| `unavailable`              | Host switch off, no runtime, old CLI, no model, model timeout or failure                    | do not show; may reduce frequency for this session |
| `cancelled`                | a newer request arrived for the same session; this request aborted                          | discard                      |

Except for `cancelled`, the phone should re-check whether `requestId` and `revision` are still the latest; discard if not.

### Failure semantics

- The service layer **never throws because a prediction fails**: switch off, no runtime, a remote old CLI not knowing the method (Method not found), or the CLI returning schema-invalid data all uniformly return `unavailable`.
- RPC-level errors (channel disconnect, timeout) may still be thrown to the phone. The phone treats **any exception as "no hint"**, does not prompt the user, and does not retry.

## Capability detection

v4 `hello.capabilities.inputPrediction`：

- `true`: the Host switch is on, and the phone may initiate predictions.
- `false` or the field absent (old Host): the phone **must not** initiate predictions.

The check must be written as `=== true`. `hostCapabilitiesSchema` is not strict, so adding this optional field is wire-compatible with old clients. The field is computed per switch on every hello by `createHello()` (`packages/services/src/spark-agent/forgeAgentConnectionScope.ts`). It shares the same decision function with the service method's gate, so the two cannot disagree.

hello can only say the Host side is enabled. If the Host connects to an old CLI on a remote (SSH), this cannot be learned through hello, and the request then gets `unavailable`.

## Switch

| Item    | Value                                                                                                                                                                                          |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| env var | `SPARK_REMOTE_INPUT_PREDICTION`, read by the desktop Host process (`packages/services/src/spark-agent/inputPredictionSwitch.ts`)                                                                 |
| values  | after trimming: unset or empty → default (on); `"1"` → on; `"0"` or any other value → off                                                                                                     |
| default | **on** (`REMOTE_INPUT_PREDICTION_DEFAULT_ENABLED = true`). User decision (2026-10-23): input prediction defaults to on across all channels. Each request calls the model once, which has a cost; set `SPARK_REMOTE_INPUT_PREDICTION=0` to disable |
| effect  | re-read on every hello and every request. Changing the process env var at runtime has no effect; restart the desktop app                                                                         |
| invalid-value behavior | invalid values (non-empty and not `"1"`) are treated as off, no error                                                                                                            |
| tests   | `packages/services/test/inputPredictionSwitch.test.ts`, `packages/services/test/forgeAgentService.v4.test.ts` (inputPrediction cases)                                                            |

An env var rather than a settings item is used because this is a Host-side master switch, not aimed at ordinary users. The initial gray stage defaulted to off; on 2026-10-23 it was changed to default-on per the user decision (consistent with phone-side all-channels default-on), with the env var kept as the off switch. If it later becomes a settings item, update this document in sync.

## Server-side behavior

### Cancel, replacement and timeout

- **Same-session replacement**: only one in-flight prediction per `sessionId`. A new request aborts the old one on arrival, and the old one returns `cancelled`. Different sessions do not affect each other.
- **Timeout**: the CLI single model call caps at 20s (`INPUT_PREDICTION_MODEL_TIMEOUT_MS`); on timeout it returns `unavailable`. Even if the model execution surface does not respond to abort in time, waiting is abandoned immediately.
- **Connection drop or process shutdown**: abort all in-flight predictions and clear the cache.
- There is currently no explicit cancel RPC. To cancel, the phone just sends the next request (which triggers replacement). If the phone simply no longer needs the result, it discards the reply.

### Cache

A 16-entry LRU cache keyed by `(sessionId, revision, normalizedDraft)`, caching terminal results (`unavailable` and `cancelled` are not cached). On a cache hit the model is not called; only this request's `requestId` is swapped in. Pure-whitespace drafts and no draft use the same key.

### Context and decision

- Context comes from the session resident in CLI memory.
  - A turn = a real user input, paired with the last non-empty assistant text before the next real user input. Synthetic messages and provider-only context count as no turns and do not truncate turns (for example hidden reminder lines written between the prompt and the answer).
  - Only the latest 6 turns: user inputs in full, assistant replies truncated to 800 chars, total budget 6000 chars; the oldest part is cut when over budget.
- With an empty draft the "next input prediction" prompt is used; with a non-empty draft the "continuation" prompt. Both require outputting 3 candidate JSONs with confidence, in the same language as the user.
- Post-filtering:
  - converge candidates to single-line continuations, stripping model-repeated draft prefixes.
  - truncate to 40.
  - drop candidates identical to the latest 2 user inputs (comparing `draft + text`, ignoring case and whitespace).
  - dedupe among candidates, taking the top 3 by confidence descending.
- Model selection follows the session's current model selection, using the auxiliary tier (the same lowest public reasoning tier as Git Commit messages). Sessions without a model selection return `unavailable`.

### Logging

Only warn is logged on degradation, containing only the event name, sessionId and error message; **drafts and session content are not logged**. Replaced requests are not logged.

## Phone-side suggestions (KMP)

1. Enable prediction only when `hello.capabilities.inputPrediction === true` and the phone-side flag is on.
2. Trigger timing: when the input box is empty, unfocused and the session idle, predict the next input; when the user pauses while typing (debounce about 600-800ms), predict a continuation. After sending a message, switching sessions or receiving a new revision, discard in-flight results.
3. Every request carries an incrementing `requestId` and the current `revision`. Discard replies whose `requestId` or `revision` is not the latest; discard `cancelled` directly.
4. The phone-side timeout is suggested at about 25s, slightly longer than the CLI's 20s, so the server's degraded result arrives first. Timeout or any exception means no hint.
5. Show `candidates[0]` only when `decision === "show"`, appended after the draft as gray text; on adoption write `draft + text`.

## Compatibility

- New Host + old CLI (e.g. an old version on remote SSH): the method does not exist; the service layer returns `unavailable`.
- Old Host: the field is absent in hello, and the phone will not send requests.
- Old phone: will not send this request. The extra optional field in hello does not affect old-phone parsing.
