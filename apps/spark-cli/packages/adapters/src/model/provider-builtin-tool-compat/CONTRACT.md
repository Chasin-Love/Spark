# provider-builtin-tool-compat

After the server executes a built-in tool, within one assistant stream it sends in order: the call header markdown -> `server_tool_use` (a name the SDK does not recognize)
-> the result markdown -> a bare `tool_result` -> the next turn. This module rewrites the structured blocks into the forms natively supported by the AI SDK
`mcp_tool_use` / `mcp_tool_result` (provider-executed), and removes the duplicate markdown rendering.
The new server format sends `mcp_tool_use` -> `mcp_tool_result` -> the result markdown directly; the structured blocks are passed through as is, and only the markdown rendering is removed.
For the spec see "Provider built-in tool multi-turn replay" in `apps/spark-cli/docs/design/v2/model/anthropic-stream-compat.md`.

Invariants:

- Only the `server_tool_use` that the SDK does not recognize is rewritten; names the SDK already supports (web_search, code_execution and so on) are passed through as is.
  The `mcp_tool_use` / `mcp_tool_result` sent by upstream are not rewritten, and `server_name` is filled in only when it is missing
  `PROVIDER_BUILTIN_TOOL_SERVER_NAME`。
- Pairing is by call id, valid only within this message, shared by the old and new formats: both the calls rewritten from the old format and the upstream `mcp_tool_use` can pair
  a bare `tool_result` or an `mcp_tool_result`.
- A bare `tool_result` is rewritten only when it pairs; an unpaired one is left to anthropic-stream-compat to drop under the original rule.
  An unpaired `mcp_tool_result` has its start, delta and stop frames dropped by this module by index (the AI SDK throws when it meets one).
- The markdown copy is confirmed by structure, not by the prefix alone: the call header must start with `**🌐` and the next block must be a server call (`server_tool_use`
  or `mcp_tool_use`); an old-format result copy must start in bold, directly follow the server call, and the next block must be the paired `tool_result` of this call;
  a new-format result summary must directly follow the paired `mcp_tool_result`, start with `**Output:**`, and immediately be followed by the summary label of the paired call
  `**<toolName>_result_summary:**`; when the text directly following the paired result starts with `**🌐`, it is confirmed by the call header instead (when the server omitted the summary).
  It is buffered before confirmation, and passed through as is if it cannot be confirmed. So the bold body directly following the call when the old format lacks a paired result, and the body after a new-format result
  that has no paired tool summary label (including a model answer starting with `**Output:**`), are both kept as is.
- State is maintained per message and cleared on `message_start`; when the stream ends, frames still in the buffer are flushed, and no content is swallowed.
- A pure protocol transform that does no IO; called only by anthropic-stream-compat at the Anthropic fetch boundary.

Behavior regression: `apps/spark-cli/packages/adapters/tests/provider-builtin-tool-compat/` (the contract, both formats),
`model-execution.test.ts` (end-to-end through the AI SDK, old format) and `provider-builtin-tool-rounds.test.ts`
(end-to-end through the Runtime, fixtures of both the new and old formats).
