# App Session Control Reverse Client

`createAppSessionControlBinding` binds the root session and workspace at the trusted protocol startup boundary. It implements the core `AppSessionControl`, maps only the twelve finite actions to the shared `appControlProtocol`, and builds no App runtime, product queue or cache in the CLI.

```text
Root tool -> shared strict RPC schema -> existing requestClient -> Host connection validation -> App owner
Cancel -> appControl/cancel -> release the subscription of that call; the target execution is not stopped
```

Injected only when the Host response of `session/requestRuntimePreferences` explicitly declares `appControlEnabled: true`. An old Host, no Host, or an explicit disable all register no App tools. A subagent, workflow child, nested workflow child and selection side chat do not inherit the port; the parentID of a fork only denotes the history source, and it can still be bound as an independent root.

callerSessionId is always taken from the startup binding, and callId/turnId/traceId come from the tool execution context. The Host re-establishes the authorization and Source through the actual connection; the client does not pass a permission mode or approve for the target. Errors keep the core stable code; a transport disconnect and an unknown response do not automatically fall back.

A tool cancellation or the end of the 310-second wait budget only cleans up the current call. A write request may already have been admitted, and the caller needs to keep the requestId for reconciliation. A read does not navigate or mark as read. Desktop continuous and mobile replayable continue to be delivered by the original Host owner.
