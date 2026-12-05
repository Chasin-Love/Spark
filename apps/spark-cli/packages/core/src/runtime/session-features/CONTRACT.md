# Session capability tags

`sessionFeatures` of AgentRuntime is the only source of truth for this session's capability tags; for the spec see
`apps/spark-cli/docs/design/v2/model/session-features-header.md`。

```text
Record point (after /workflow expansion, tool-result settlement, and main-loop request preparation) → recordSessionFeature → in-memory Set (synchronous)
                                                         └→ serial merged write of the session entry (read first then write, failures only log a warn)
runtime model handle on each call → readSessionFeatures → call context → the adapter writes x-zcode-session-features
Cold recovery → restoreSessionFeaturesOnResume: entry ∪ derived from persisted history
```

- Only grows, never shrinks: compact, rewind and cold recovery never revoke a tag.
- Each runtime records only the capabilities of its own session; sub-agents and workflow sub-actors start empty.
- The first model request after a record point always carries the new tag, independent of the entry write result.
- Entry writes are serial and read the latest set at execution time; before each write the entry and memory are read and unioned, and if they cannot be read this write is skipped,
  so a tag the current version recognizes never decreases in the entry. Tags outside the vocabulary are ignored on read, and a later write during a downgrade removes them.
- Entry reads and writes are both best-effort: a read or write failure only logs a warn and does not change the recovery or settlement result.
- Does not change the order or persistence steps of tool-result settlement; it only reads the results.
- The ToolSearch mode tag is set only by the turn-loop after request preparation, taking the effective mode of `prepared.toolSearch`;
  request preparation itself writes no state, and requests from compact, goal validation and Memory do not set it.
- The BUA/CUA tags are set by "real attempt", regardless of success and isError: the trusted keys that node-repl-host writes into the `mcp__node_repl__js` result
  (`zcode/nodeReplBrowserUse`, `zcode/nodeReplComputerUse`), and any settled result of the old computer-use MCP tool whose registry entry certification group is
  `official_cua`; the tool name alone is not accepted. Neither path can be derived from history, so they rely on the entry only.
- `workflow_auto_attempt` is set by "attempt": it is set whenever CreateWorkflow has a settled result, and not set when the error type is `permission_denied` or
  `tool_not_found`; on a successful start it appears together with `workflow_auto`. History only accepts tool parts in `completed` state,
  and the `error` state cannot tell a permission denial apart, so it relies on the entry only.

Behavior regression is in `tests/session-features/`.
