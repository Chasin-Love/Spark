# Session tool display

The UI module owns summaries and details for ListSessions, ReadSession, SendToSession, WaitSessions.
Externals pick the renderer or reuse read-only detail sections through contract.ts; input follows ToolCallBlockRenderContext.

- The tool call is the only data source; no cross-session title cache, service call, or business state copy.
- Tool failure wins; admission, delivery, and wait states are expressed separately, and target-task success is not inferred from completed.
- Missing fields show only known info, with no internal routing or whole-JSON output. Message originals are kept.
- ToolLayout holds collapse state; ToolDetailSection holds only clipboard feedback; snapshot loading follows injected callbacks.
- Full display rules and acceptance entries: docs/ui/tool-display-rendering.md.
