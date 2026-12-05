# Model-IO to Anthropic Messages Trajectory Conversion Tool

Status: complete

## Background

`tools/prompt-trajectory derive` currently only supports the `trajectory.jsonl` recorded by prompt-trajectory itself. The Spark CLI runtime also outputs real `model-io-*.jsonl` under `~/.spark/cli/debug` or `~/.spark/cli/rollout`, whose request body may be delta-compressed against the previous model-io record, and which contains sidecar requests such as `session_title`.

To review the prompt of the whole main session finally sent to the provider, a complete model-io session needs to be converted into a single Anthropic Messages format request trajectory, rather than exporting each model-io request separately.

## Goals

- Add a reusable prompt-trajectory command that generates an Anthropic Messages format trajectory JSON from Spark `model-io*.jsonl`.
- By default only include the main session requests with `querySource === "main_turn"`, excluding sidecars such as `session_title`.
- Before the conversion, first expand the model-io delta in the original file order, then filter by querySource, to avoid a sidecar insertion causing the main session to be misjudged as non-incremental.
- Output `anthropic_trajectory.json`, to directly review the final provider-visible messages of the whole main session.
- Also reuse the existing derive manifest/trajectories output, to make it easy to check whether a `non-incremental-change` split appears.

## Non-goals

- Do not merge sidecars such as subagent, compact and web_search_tool into the main session trajectory by default.
- Do not add a production runtime dependency; this capability only belongs to the `@spark/prompt-trajectory` test tool.
- Do not change the runtime model-io record format.

## Command contract

```bash
pnpm --filter @spark/prompt-trajectory model-io -- \
  --input ~/.spark/cli/debug/model-io-<session>.jsonl \
  --out tools/prompt-trajectory/out/<run>
```

Default behavior:

- When `--query-source` is omitted, `main_turn` is used.
- `--input` is required.
- `--out` is required.

Output:

- `anthropic_trajectory.json`: the Anthropic Messages request body of the first derived trajectory. When the main session has no split, it is the complete single trajectory.
- `manifest.json`: reuses the existing derive manifest.
- `trajectories/*.openai_request_body.json` and `trajectories/*.anthropic_request_body.json`: reuse the existing per-trajectory debug artifacts.

### ToolSearch synthesis mode

`model-io` and `derive` have an optional `--ignore-tool-search-changes`, off by default, used only for offline trajectory synthesis when the provider
is already responsible for handling tool changes. The top-level `tools` never took part in the continuity comparison; this switch only relaxes the
ToolSearch projection differences in messages, and does not modify production requests, logs, cache policy or session persistence.

```text
Original request (unchanged) -> comparison copy ignores the ToolSearch projection -> continuity judgment
                                                ↓
                        the synthesized segment uses the last real request + the final reply
```

- The comparison ignores, in the native `tool_result.content` array corresponding to a real `ToolSearch` callID,
  the `tool_reference` and two exact placeholder texts: `[Tool references removed - tools no longer available]`,
  `[Tool references removed - tool search not enabled]`. Reference additions/removals, restoration and order changes do not split a segment.
- The comparison ignores the standalone ToolSearch add, remove and restore catalog `system-reminder` blocks in a user message;
  it recognizes the current Native/Local copy and the connection-reason copy in old logs, while other reminders and the user body are kept.
  A message occupied solely by an announcement may be omitted in the comparison copy; the regression uses the output of the current announcement generator to verify the recognition rules.
- The comparison ignores the `Tool loaded.` derived after a successful ToolSearch result batch that contains native references, and each valid result
  corresponds to at most one hint; parallel results and the adjacent user merge shape are supported. Ordinary body text, other tool outputs, and same-name text after a failed or
  reference-less result are still compared strictly, and the exported content keeps the hint in the last real request.
- The ToolSearch callID, call name, input, result error status, ordinary result text, as well as other tool results,
  thinking, ordinary body text, Continue and compact history changes are still compared strictly. All tool messages are not ignored generically.
- The switch only affects the comparison; the exported content still uses the last real request of that segment, keeping its tools, references, announcements,
  placeholder text and the final response, without merging tool schemas, reviving filtered historical references, or forging calls or results.
- The manifest records `ignoreToolSearchChanges: true` only when it is on, and the default output contract is unchanged. The synthesized artifact
  does not mean the wire is the same turn by turn or the cache has hit; the original model-io/ledger remains the per-turn source of truth.
- The regression covers default strict segmentation, merging after removal/restoration when on, announcement migration, mixed text/reference order preservation,
  call/result identity and non-ToolSearch negative cases, thinking completion, delta/sidecar, the two CLI entries and file output.

## Acceptance

### Continuity judgment (2026-09-12)

`non-incremental-change` means the recorded content changed non-incrementally; it does not mean the runtime was cancelled or the provider
cache missed. The only source of truth for continuity is the adjacent requests after the delta is expanded; the response only supplements that request's reply.

```text
Original model-io -> expand all deltas -> filter by querySource
                                      ↓
Previous request + response summary <- the corresponding complete assistant in the next request
                                      ↓
Continuity comparison -> complete trajectory / split at the real rewrite point
```

- The text/toolCalls of a model-io response are a lossy summary, and do not contain the complete structure and signature of the thinking block.
  When the next request keeps the previous request's prefix, and the immediately following assistant, after removing thinking/redacted_thinking, matches
  the full text of the summary, use that real assistant to complete the previous reply, keeping the thinking and signature as they are.
  Do not fabricate a provider block or signature from reasoningText; when there is no later request, export with the existing summary.
- Only the user at the end of the previous sequence is allowed to append blocks, on the premise that the original content blocks are completely unchanged; the other
  message attributes must be identical. Rewriting, deleting or reordering an original block, a role change, or extending a non-final message must not be accepted.
- The thinking, signature, body text, tool input/result and reminders that already appear in a real request all take part in the
  strict comparison. Only the existing cache_control drift is ignored during the comparison, and the final artifact keeps the original value of the latest request.
- Keep the segmentation of a real compact and of history rewrites; do not change the runtime, provider request, cache, permission,
  desktop continuous or mobile replayable behavior. Re-parsing a history file does not request the model and does not write the session store.
- The regression covers complete thinking/signature, redacted thinking, sidecar/delta, a trailing user append and negative cases;
  after the real sample is re-exported, the latest request and all inserted reminders are compared one by one.

- Can read a real Spark model-io JSONL.
- Can correctly expand the `bodyMessagesKind: "delta"` / `bodyMessageOffset` compression.
- A `session_title` request does not enter the default main trajectory.
- An append-only full continuation in main_turn is not misjudged as `non-incremental-change`.
- Unit tests cover delta expansion, sidecar filtering and the Anthropic Messages output file.

Verification command:

```bash
pnpm --filter @spark/prompt-trajectory exec node --import tsx --test 'tests/*.test.ts'
pnpm --filter @spark/prompt-trajectory typecheck
pnpm --filter @spark/prompt-trajectory exec oxlint --no-ignore src tests scripts
```
