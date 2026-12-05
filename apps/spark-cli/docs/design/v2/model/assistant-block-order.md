# Assistant content block order

Status: Implemented (2026-11-04, based on `origin/feat/2.1.296` `7749873762`)

## Goal

One model response has three kinds of blocks: thinking, text and tool calls. This spec defines:

- Save these blocks in the order the model output them.
- Put them back into the next request by a fixed rule.
- The live request and the cold-resume request send identical bytes for the same message.
- Old messages (with no order information) send unchanged request bytes. Old messages with a browser turn-end screenshot are an exception, see "Compatibility".

No table schema change and no migration.

## Problem

Before the change, an assistant reply was stored in three parts:

- `reasoning[]`；
- A piece of text, where multiple text blocks are joined directly with no separator;
- `toolCalls`。

On replay it is always arranged as `[all thinking, one piece of text, all tool_use]`. The order of parts in the database is the DB write order, not the stream order:
read-only tools are written during the stream, while reasoning and text are written after the stream ends. This brings three problems:

1. When thinking blocks follow the text, the text is moved behind those thinking blocks. Anthropic validates the prefix that a thinking block signature corresponds to (everything
   before this block). On channels that run this validation, a request with a changed prefix returns 400
   (`The block is bound to a different conversation`). Real provider replay has confirmed it: moving a text block and
   changing what precedes a thinking block returns 400; moving only tool_use returns 200.
2. Multiple text blocks are joined into one piece, for example `"Let me check.Now edit."`.
3. The live UI shows each text block on its own line, while after cold resume only one line is left.

## Terms

- **Block**: one reasoning, text or tool content block in one provider response. A tool executed by the server is also a block.
- **blockIndex**: the arrival sequence number of a block within this response, see below.
- **Ordered message**: an assistant message that meets the "ordered judgment" below. Other assistant messages are **old messages**.
- **Entry**: one assistant entry in MessageHistory. A message containing server tools is split into multiple entries,
  see [Anthropic Stream Compat](./anthropic-stream-compat.md) "Provider built-in tool multi-turn replay".

## Data flow

```text
provider stream events
   │  the core assembler assigns blockIndex to every block (on the non-streaming path the adapter assigns it by result.content)
   ▼
write to DB: reasoning / text / tool parts all carry blockIndex (write timing unchanged)
   │
   ├─► read boundary (session-store repository): the parts of an assistant message are stably sorted by blockIndex
   │        └─► V4 cold resume, the old protocol mapping, services and fork all get the stream order
   │
   ├─► live: buildAssistantEntries(ordered blocks) ─┐
   └─► cold resume: the hydrator judges it an ordered message ──────┴─► the same constructor, producing the same entries
                    ▼
request projection: transform arranges content and toolCalls by blockIndex (all providers)
          Anthropic: blank text filtering + tool calls moved back + trailing thinking block ─► the rest is left to the AI SDK
```

## blockIndex

### Meaning

- The arrival sequence number of a block within one model response, starting from 0.
- reasoning, text and tool (including tools executed by the server) share one number space.
- Numbers need not be contiguous; they are used only for sorting and do not indicate a count.
- When a server tool splits a response into multiple rounds, the counter is not reset.

### Position

| Position | Field | Validation |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| DB: `TextPart` / `ReasoningPart` / `ToolPart` | Optional top-level `blockIndex?: number`, stored in the `part.data` JSON, at the same level as `ToolPart.declarationIndex` | parts have no strict schema; it does not enter the App protocol, and message-mapper copies only known fields |
| Memory: `ModelToolCall` / `ToolCallInput` | Optional `blockIndex` | the `toolCalls` of `modelInputMessageJsonSchema` is a loose array |
| Memory: `ModelTextContentBlock` / `ModelReasoningContentBlock` | Optional `blockIndex` | declared explicitly as `{ type: "integer", minimum: 0 }` in the text / reasoning branches of the strict `modelInputMessageJsonSchema`; other unknown fields are still rejected |

- It is not put into the `metadata` of reasoning. The hydrator turns `metadata` as is into `providerOptions`, and putting it there would
  break the empty-reasoning judgment and also risks entering the request.
- Messages in memory are not persisted, and the runtime does not validate `modelInputMessageJsonSchema`. Declaring this field in the schema does not cause
  data loss on downgrade.
- `transform.ts` builds AI SDK parts field by field, and `blockIndex` does not enter the provider request.

### Assignment

Assigned in only two places:

**Streaming** (`core/src/runtime/methods/model.ts`, one counter per model request):

| Block | When assigned |
| --------- | ------------------------------------------------------------------------------------------------ |
| reasoning | when `getOrCreateReasoningBlock` creates a new block (covering a delta with no start event) |
| text | when `text_start` creates a new block. If a `text_delta` finds no matching block, or another block has been assigned after that block, a new block is opened |
| tool | at `tool_input_start`. A `tool_call` with no start event (for example `mcp_tool_use`) is assigned at `tool_call` |

- The provider's sequence number is not used. The `tool_use` event id of Anthropic is `toolu_...`, not the block position.
- openai-compatible does not close the text block after a tool call, and the text id is reused (`txt-0`), hence the "open a new block" rule above.
  When this response already has a text block and the new block has no `text_start`, a `text_start` event is added so the live UI breaks the line.
  The first text block gets no added event, and the event stream is the same as before the change.
- The `blockIndex` of a tool call is written into the call object before push, `onStreamToolCall` and the server tool round split.
- Results and snapshots gain `textBlocks` (`RuntimeModelTextResult`, `RuntimeModelStreamSnapshot`,
  `ProviderToolRound`, contracts `ModelTextResult`). `text` is still all text joined directly,
  and `modelResponse`, the Stop hook, TUI dedup and the turn machine are unchanged.

**Non-streaming** (`adapters/src/model/runner-generate.ts`): numbers by the order of the AI SDK `result.content`: reasoning,
text and tool-call, skipping other types such as tool-result, source and file. Structured output is not assigned.

### Writing

Write timing is unchanged. Every write carries `blockIndex`:

- A reasoning part carries the number of its block.
- Text writes one text part per block by `textBlocks`. Empty-string blocks are not written.
- The reasoning, each text segment and the server tool part in a server tool round (`provider-tool-rounds/cards.ts`) all carry a number.
- Every write of a tool part in pending, running, completed / error carries a number. Later writes of the same part go through a conflict update in
  `savePart` and replace `data` as a whole (keeping only `fromModel` / `toModel` / `model`), so missing it once would
  lose the number. After it is lost, the whole message is handled as an old message, with no error and no log, and the sort goes back to the layout before the change. **Maintenance constraint**: when adding a
  tool part write point, the `blockIndex` of the call object must be carried.
- On cancel, write by the `textBlocks` in the snapshot (`cancelled-stream-persistence.ts`).
- When automation fallback replaces the text, only one fallback text block is written, with the number being the current maximum plus 1.
- `declarationIndex` is no longer written; the read logic is kept for old data.

A browser turn-end screenshot part (`state.input.source === "browser_turn_end"`) is not a model block and carries no `blockIndex`.
When `state` or `state.input` is missing at recognition (corrupted data), it is handled as an ordinary tool part, and one bad part does not break the reading of the whole session.

### Tool execution and result order

Local tool results are committed in the order sorted stably by `blockIndex`, and sorting is done only once in `executeToolCallsForModelStep`.
A read-only tool executed early in the stream writes a pending part and starts executing when `tool_call` arrives; the scheduling, pending part writes
and execution of other tools also follow the sorted order. The three commit paths, normal end, stream-break recovery and execution model fallback, all pass through here.

- Reason: the `blockIndex` of a tool is assigned at `tool_input_start`, while `toolCalls` is arranged by `tool_call` arrival. When the two differ,
  the live result follows arrival order, while cold resume (`selectToolPartsForHistory`) follows `blockIndex`, and the request bytes differ. With only one order source,
  the tool_use and result order of live and cold resume are consistent.
- Sort only when all calls have a legal `blockIndex`; old data and unnumbered non-streaming results keep the original order.
- For Anthropic and Responses the blocks arrive in sequence and the two orders are the same, so behavior is unchanged. openai-compatible emits
  all `tool_call` by index at stream end, and the two orders differ only when the name of a later call arrives first; then the execution and result order becomes the block start order.

## Reading

### Ordered judgment

An assistant message is an ordered message when it meets both of the following:

1. It has at least one reasoning, text or tool part;
2. All reasoning / text / tool parts have a legal `blockIndex`. The browser turn-end screenshot part does not take part in the judgment.

When not met, it is handled as an old message. There is no "partially ordered" handling.

Whether `blockIndex` is legal is judged by the contracts `isBlockIndex` (non-negative integer) in all three layers: the DB, the runtime and the request projection.
Only the DB layer requires at least one block part: an old message with no block part stays on the old path, and the handling of empty messages is unchanged.

### Read-boundary sorting

The two decode points of the session-store repository (`messages()`, `messageWithParts()`) sort ordered messages stably:

- Re-arrange by `blockIndex` only among the positions occupied by reasoning / text / tool parts.
- The positions of other parts such as step-start, step-finish and file are unchanged.
- When numbers are equal the physical order is kept. Retry parts of the same tool call share a number, and "take the last part for the same callID" still holds.
- Old messages keep the physical order.

### Model history recovery

For each assistant message, `session-history-hydrator.ts`:

1. First skips the browser turn-end screenshot part. It does not enter the model history. Live never put it into the model history; cold resume used to turn it into
   a tool call plus result, making the cold-resume request differ from live. The UI still shows it from the raw parts. This step applies to both old and new messages,
   so an old message with a screenshot has one cache miss, see "Compatibility".
2. Ordered message: map the parts to blocks and call the unified constructor `buildAssistantEntries`. Local tool results are output in `blockIndex`
   order.
3. Old message: the existing logic is unchanged. Tools are selected and sorted by `selectToolPartsForHistory`: by `blockIndex` when all have it,
   otherwise by `declarationIndex` when all have it, otherwise by physical order. For the same callID only the last part is taken.

### Unified constructor

`buildAssistantEntries({ blocks, model, usage, groupKey, keepEmptyFinal })`
(`core/src/agent/message-history.ts`) is the only entry through which live and cold resume build ordered assistant entries:

- Stable sort by `blockIndex`.
- Remove reasoning with no content (`hasAssistantReasoningContent`) and empty-string text.
- Split into rounds on meeting a server tool, with the split rule unchanged.
- Put local tools into the last entry.
- `content` is an unmerged block array, and `toolCalls` carry `blockIndex`.
- usage is attached only when there is no round split.

Live callers: `commitAssistantToTurnRequest`, the cancel path, the streaming coordinator recovery path, server tool rounds.
`createRuntimeAssistantEntry` is used only for old messages, the memory agent and the empty-usage anchor of turn-stop. What it builds is an old entry,
with no `blockIndex`: a non-streaming result numbers reasoning on the original object, and this is removed when copying here, so an old entry is not taken as partially ordered.

The two functions share the entry shell and the tool call copy function: a tool call copies only id, name, input and modelCallWrapper,
and runtime marks such as `providerExecuted` do not enter history; an ordered entry additionally carries `blockIndex`. The group key of server tools is written by
`withCompactGroupKey` in both.

## Request projection

### Arrangement (all providers)

When `transform.ts` builds an assistant message, it judges and arranges with `orderedAssistantItems`:

- All content blocks and tool calls have a legal `blockIndex`: put them together and stably sort by `blockIndex`, with content blocks first when numbers are equal.
- Otherwise keep the old concatenation `[...content, ...tools]`.

This step only changes the order and does not merge blocks. The Anthropic rules below also use `orderedAssistantItems`, so the ordered judgment and
arrangement result are the same on both sides.

### Anthropic rules

Run per entry in `reasoning-history-normalization.ts`. They handle only ordered entries, computed after the cross-model filter.
These rules only delete or move blocks and never merge blocks.

**Block-by-block merge**

Rules a and b are not run once on the whole entry, but add blocks one at a time in `blockIndex` order:

1. The first block becomes the result by itself.
2. After that, each time a block is added, run a and then b on "the previous result + the new block" to get the new result.

Blocks already deleted or moved in a previous step are not restored. So the result differs from "running once on the whole entry" in two shapes:

- When blank text is the current last block, there is no block after it yet, so it does not meet "thinking blocks on both sides", and it is deleted (except when only thinking blocks would remain).
- When a thinking block after a tool is added, if the content block before it is not a thinking block, the tool has already been moved to the end; a later occurrence of
  "thinking -> tool_use -> thinking" only affects the remaining order.

**a. Blank text filtering**

- Remove text blocks that are pure whitespace. Keep them when both neighbors are thinking blocks.
- If only thinking blocks remain after filtering, give up this filtering and use the blocks from before filtering.

**b. Move tool calls back**

- When non-tool blocks follow the first tool_use, move all tool_use to the end, keeping the relative order among the tools.
- Exception: when "thinking -> tool_use(s) -> thinking" appears, keep the original order.

The order in the request is expressed by renumbering `blockIndex`, changing only the request copy and not the canonical history.

| Model output | Replay |
| --------------------------------- | ----------------------------------------------------------------------------- |
| `[thinkingA, textP, t1, textQ]` | `[thinkingA, textP, textQ, t1]` |
| `[thinkingA, t1, thinkingB, t2]` | hits the exception, unchanged |
| `[thinkingA, textP, t1, thinkingB, t2]` | `[thinkingA, textP, thinkingB, t1, t2]` |
| `[thinkingA, textP, t1, t2]` | unchanged (no other block after the tools) |
| `[textP, t1, thinkingA, t2, thinkingB]` | `[textP, thinkingA, t1, t2, thinkingB]` (t1 already moved back when thinkingA is added; the exception is hit when thinkingB is added) |
| `[thinkingA, blank, thinkingB, textP, t1]` | unchanged (blank is between two thinking blocks) |
| `[textP, thinkingA, blank, thinkingB, t1]` | `[textP, thinkingA, thinkingB, t1]` (blank is the last block when added, so it is deleted) |
| `[blank, thinkingA, textP, t1]` | `[thinkingA, textP, t1]` |
| `[t1, textP, t2]` | `[textP, t1, t2]` |

**c. Trailing thinking blocks**

`removeTrailingReasoning` handles only the last message in the request. For ordered entries, it deletes the trailing consecutive thinking blocks in request order,
and does not re-run a and b. Old entries still use the original rules.

**Signature repair**

For the `[Thinking removed]` text block appended by `removeRejectedReasoning`, `blockIndex` takes the maximum number plus 1, and then the
block-by-block merge is run again. `repairEmptyAssistantContent` is unchanged.

After a successful repair, the `signedReasoningReset` mark ([Anthropic Reasoning History Replay](./anthropic-reasoning-history-replay.md))
also applies to ordered entries: live marks the first assistant with `markRepairedStep` on the result of `buildAssistantEntries`;
the ordered branch of cold resume does the same marking on the same construction result by message metadata, so the entries on both sides match. Later requests, when deleting the
signed thinking before the mark, also call `removeRejectedReasoning`, and ordered entries again run the block-by-block merge, matching the bytes sent in the repair round.

**d. Replies with no visible content**

When there is no tool call and every block is thinking or pure blank text (including `(no content)`), delete this assistant; ordered entries and old entries use the same
judgment. Deletion is the first step of the core request projection, executed only in the Anthropic Messages protocol;
（[Anthropic Reasoning History Replay](./anthropic-reasoning-history-replay.md)「Core: which assistant messages exist」）。
the adapter deletes and merges no messages. A string content and an empty array are not deleted: a reply with no output at all is stored as an empty string, carrying usage,
kept as an estimation anchor; every block of an empty array meets the condition, so it is excluded separately.

- An ordered reply with only blank text (for example the model replied only `"\n\n"`) is deleted. This is a change this time:
  before the change, the content of a reply with no thinking block was a string, and this rule only handles arrays, so it did not apply. Live sent `"\n\n"`;
  cold resume skipped this reply when there was no usage, and also sent `"\n\n"` when there was usage, so the two sides could be inconsistent. Now the
  content of an ordered entry is an array, and live and cold resume both delete it, so both sides are consistent. Old messages are still strings, with request bytes unchanged.
- A reply with only thinking and blank, such as `[thinkingA, "\n\n"]`, is also deleted, the same as a reply with only thinking blocks. Before the change it entered the request as is (rule a
  deletes the blank and only thinking blocks remain, so filtering is given up); for a session that already has such a reply, after the upgrade the prefix cache is invalidated once from that reply on; a channel that validates prefixes
  may also reject once, recovered by the signature repair (see "Accepted effects" of Anthropic Reasoning History Replay).
- Deletion is judged per entry, not over a whole run of adjacent entries. Adjacent assistant entries are composed into one message by the AI SDK, which has only the following two sources;
  deleting per entry brings no new prefix change in either:
  - An output-limit continuation saved before the change: then the continuation hint was only in this round's request and not written into history, so in the next round the two replies are adjacent. In the
    request that produced the second one, the thinking-only first one had already been deleted (then it was followed by the continuation hint). When deleting per entry, the content before the second thinking block matches what it was when produced,
    only missing the continuation hint (an existing difference); keeping the whole run would instead put the first one's thinking back. Now the continuation hint is written into history as a hidden record
    (`docs/model-request-output-tokens.md` "Output-limit Continue recovery"), sitting between the two replies, so they are no longer adjacent.
  - A server tool with no result: appears only when the interruption closing itself fails, and only live (cold resume replays an INTERRUPTED result,
    and the entry carries a tool call, so it is not deleted). Then this call has already been dropped from history, and the content before the later thinking block had changed anyway.

### Behavior handed to the AI SDK

Spark does not merge messages or text blocks itself. All protocols accept the serialization result of the AI SDK:

- Anthropic: `groupIntoBlocks` merges adjacent assistant entries; only when the last message of the request is an assistant, its last
  text part is trimmed; empty-string text parts are discarded; message-level cache control is put only on the last part. When a server tool splits one message
  into multiple entries, the rules above run only within each entry and do not move blocks across entries.
- chat-completions: text is joined directly by the AI SDK.
- Responses: multiple items are generated in order. Only new messages are affected.

## App projection

- Cold resume outputs rows from the sorted parts, with one line per text block, as live does.
- Feedback: `onAssistantFeedbackUpdated` acts on the last text row of that entity. The UI reads feedback from the last text row;
  before, it acted on the first row, and with multiple rows the feedback was not shown.
- Search index: `sparkTaskIndexSyncer` joins all text parts of an assistant message directly in order, restoring the content of the single text part
  from before the change, then handles it by the original rules (trim, skip empty text, total length cap). The index content of ordinary messages is the same as before the change.
  For messages with server tool rounds, only the last text part was taken before, and now the text of all rounds is included.
- session-transcript and subagent queries join text parts with `"\n\n"`. A message with multiple text blocks changes from `"AB"` to
  `"A\n\nB"`, consistent with the UI copy result.
- Progress of bots `/status`: when a task is running with no live progress, read the last block, in order, of the most recent assistant message
  (`readLatestTaskProgress`). A message with multiple text blocks now shows the last text block, where before it showed the whole text.

## Compatibility

- **Old messages**: take the old logic, request bytes unchanged, with no one-time cache miss after the upgrade. The exception is an old message with a browser turn-end screenshot:
  before, cold resume replayed the screenshot as a tool call plus result; after the upgrade it is no longer replayed (consistent with live), so from this message on there is one
  cache miss. This is an accepted cost. The order of other tools in this message also changes: the screenshot part has no `declarationIndex`, and before, the whole
  message therefore arranged tools in physical order; after skipping the screenshot, the remaining tools all have `declarationIndex` and are arranged in declaration order. This change
  is included in the same cache miss.
- **Mixed messages**: as soon as one model block part lacks `blockIndex`, the whole message is handled as an old message, with no error and no log.
  All current write points carry the number. A mixed message can only come from an old version rewriting the same part after a downgrade, or from a write point added later that forgets it
  (see the maintenance constraint under "Writing").
- **Downgrade**: an old version ignores `blockIndex`. It joins multiple text parts with `"\n\n"`, puts thinking blocks first, and arranges tools in physical
  order: new writes carry no `declarationIndex`, the old version has no declaration number to use, and read-only tools written first during the stream come first.
  The result differs in bytes from what the new version sends, with one cache miss. If in some message a thinking block follows the text,
  a channel that runs signature validation may return 400. The old UI shows a few extra lines, and the old search index takes only the last piece of text.

## Known differences (out of scope for this spec)

- When a server tool has no result: when the stream ends, fails or is cancelled it is first closed as interrupted ([Anthropic Stream Compat](./anthropic-stream-compat.md)
  "Interruption closing"), and live and cold resume both replay it as tool_use + an INTERRUPTED error result. Only when the closing itself fails does live drop
  this call, while cold resume still replays it as INTERRUPTED.
- Stream-break recovery when a local tool has already been committed: live does not carry the server round of this attempt, while cold resume replays it (existing before the change), see the
  [local issue](../../../../../../docs/issues/stream-recovery-provider-round/01-cold-resume-replays-dropped-provider-round.md).
- When the user stops midway: live does not keep local tools, and cold resume replays them as INTERRUPTED.
- In-progress text at stop time does not become a separate block.
- An empty text block (`""`) is not written to the DB and does not enter the request. An empty text block between two thinking blocks therefore takes no position: when the model outputs
  `[thinkingA, "", thinkingB, textP]`, the request is `[thinkingA, thinkingB, textP]`.
- In the exception shape of moving tool calls back, an assistant entry may end with a thinking block. When this assistant is the last non-system
  message, the AI SDK drops the message-level cache control.

## Tests

- contracts / core: `json-schema.test.ts` accepts text / reasoning blocks with `blockIndex` and still rejects other unknown fields.
- core：
  - Streaming assignment: the Anthropic event sequence; block splitting when openai-compatible reuses the text id after a tool; a
    `tool_call` with no start event; the counter is not reset when a server tool splits rounds.
  - Every DB write point writes `blockIndex`, including the repeated writes of pending -> running -> completed.
  - The unified constructor, the hydrator ordered branch, `selectToolPartsForHistory`, and the screenshot part not entering the model history.
  - Request projection deletes per entry: of two adjacent assistant entries only the thinking-only one is deleted (the output-limit continuation shape saved before the change).
- Byte consistency: real SQLite + a captured Anthropic request body, the live request of the same interleaved message equals the cold-resume request.
- Old data: tool DB write order inconsistent with `declarationIndex`, a single text part, old messages with reasoning; the history and request body after cold resume
  are exactly the same as the layout before the change.
- adapters: transform arranges and `blockIndex` does not enter the request; the shape table of block-by-block merge (abbreviations are the same as E2E I76), trailing thinking blocks,
  the adapter not deleting an ordered reply with only thinking and blank, signature repair (an ordered entry before the repair mark, in later requests,
  matches the bytes resent in the repair round); when a non-streaming result does not match, the whole message is not numbered;
  repository sorting keeps the physical order for old data and mixed data,
  and a corrupted tool part missing `state` or `input` does not break reading.
- bootstrap: transcript-hydration outputs multiple text rows; feedback lands on the last text row. tool-history-order goes through real SQLite:
  server calls and local tools share numbers (write=0, native=1, read=2), a server call with no result is replayed as an interrupted error result,
  the read boundary returns the stream order by `blockIndex`, and the live, cold-resume and after-fallback requests are the same; the stream-break recovery case asserts per "Known differences"
  the extra server round of cold resume. Another case makes the order of `tool_input_start`
  opposite to the arrival order of `tool_call`, and the tool_use and results of live and cold resume are both arranged by `blockIndex`.
- prompt-trajectory: after the request deletes pure-blank text blocks, the model-io summary can still recognize the same reply, and the trajectory is not split.
- Desktop E2E (I76, `conversation-session/conversation-session-assistant-block-order`):
  - Block-shape replay in the same session (S16 as a separate case): the row order of live and cold resume; the block order of each shape of the follow-up request equals the rule table above;
    the requests before and after cold resume only append at the end; all thinking signatures are carried back as is; adjacent main requests of the same session are compared one by one by the captured request body,
    all only appending at the end, with no exception. The trajectory tool rebuilds the response from the model-io summary and cannot express the server tool
    round split of S20, so it is not used for judgment. Besides the Read shape, there are:
    - S18: Write is not a read-only tool and executes and writes to the DB only after the stream ends. The row order of live and cold resume is text P, Write card, text Q.
    - S19: the response stops at the output limit (`max_tokens`). The auto-continue request carries back the blocks already output in stream order, and the last one is the continuation hint.
      The continuation hint is written into history as a hidden record (TS09-CONTINUE), and later requests keep it as is: the two replies before and after the continuation are two assistant
      messages, separated by the continuation hint, each arranged in stream order.
    - S20: a server tool (a `server_tool_use` with an unknown name plus `tool_result`) splits one response into two rounds. The number is not reset across rounds,
      and both the row order and the request follow the stream order.
  - Blocks completed at stop time, feedback landing on the last text row and kept after cold resume, task search finding the first piece of text, and the phone `/remote` row order.
  - A reply with only thinking and blank (S16) does not enter the follow-up request: neither the thinking text nor the blank is sent, both user messages before and after are in the request, and the request is the same before and after
    cold resume.
  - openai-compatible keeps outputting text after a tool call: live and cold resume both split it into two rows, and the follow-up request is the same.
  - Old messages: while the app is closed, rewrite a completed message into the storage format from before the change (remove `blockIndex`, merge multiple text parts
    into one, write `declarationIndex` back to tool parts). After restart the follow-up request is sent in the old layout
    `[all thinking, one piece of text, all tool_use]`. Then append a new message in the same session; the requests before and after cold resume only append at the end,
    and the bytes of the old message do not change. Old data whose tool DB write order is inconsistent with `declarationIndex` is covered by unit tests.
- Desktop E2E (`manual-review/pending/conversation-session-browser-use-iab-full-chain`): the turn-end screenshot part does not enter the
  model history. A turn opens a page only once and completes normally, producing a turn-end screenshot; one follow-up is sent before and one after cold resume, the request has only the one model-initiated
  tool call, and the messages of the screenshot turn do not change before and after cold resume. The user message of the follow-up before cold resume is not compared: live adds built-in browser context
  to it in the in-memory history, the DB stores only the user's original text, and the two differ after cold resume (existing before the change, unrelated to this spec).
- Covered by unit tests only (the desktop has no trigger entry):
  - Non-streaming path: the adapter numbers by `result.content`; when it does not match the normalized text / reasoning / toolCalls, it does not number,
    and treats the message as old data. The desktop protocol side fixes `modelStreaming: "on"`.
  - Trailing thinking blocks: effective only when the last message of the request is an assistant. The last message of a desktop request is a user message, a continuation hint or a tool result.
  - `blockIndex` of the signature repair placeholder block: the placeholder block is always last, and with or without a number the request bytes are the same, so E2E cannot tell them apart. The retry flow of
    signature repair is covered by I72.
