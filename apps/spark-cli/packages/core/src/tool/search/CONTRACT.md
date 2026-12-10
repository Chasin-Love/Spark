# Tool discovery

Registers the existing search schema, the ToolSearch/DeferredToolCall entry and the request projection, keeping the existing call path.

- `ToolSearch` is the only execution identity, and the Local request name is `LocalToolSearch`; permission and scheduling are handled by the original executor.
- The original history and the compact metadata are the source of discovery state; the projection only derives the current request and adds no shared state.
- A request retry reuses the prepared result; a new request pairs the projected call, result, reference and announcement by the current mode.
- Search only returns names in the catalog and does not execute the target tool; the keyword is not interpreted as a user-supplied regular expression.
- The live catalog is read through `ToolSearchExecutionContext` without modifying the parallel-batch registry; connection and config lifecycle belong to MCP.
- The old-name increment keeps the strict three-array contract; MCP state uses a separate metadata extension that is validated on its own.

For the spec see [ToolSearch spec](../../../../../docs/design/v2/tool/19-tool-search.md).
