# MCP runtime boundary

For the full spec see `docs/mcp-async-tool-catalog-cache.md`.

- The adapter owns connection records, catalogs and recovery tasks, and is the only committer of connections and failures; the pool only manages leases. The config source publishes the complete config, sessions in the same process with identical input share one config source, and each session holds one view that can be released idempotently; the session owns the config subscription and reconcile, and projects the view only from the in-memory snapshot. Cache publication handles write-back dedup and does not own connections.
- A record with an authorization failure (`oauth_authorization_failed`) keeps its last valid catalog and reconnects on the next tool execution; other failures clear the catalog.
- Config identity always uses `mcpConfigKey`; availability always uses `classifyServer`. Ordinary steps fix the tools and announcements, while ToolSearch can read them live.
- The config loader reads plugin options through the private config entry of `plugin-host-queries`, reusing the startup layering rules; the shared watcher watches the private files and republishes the config after saves and deletes. Repo options cannot enter MCP variable expansion.
- Ownership is decided by the port marker: a borrowed port has a fixed range and no lifecycle authority, and only waits for the pending servers it needs (the union of the servers referenced by `mcpServers` and `tools`).
- Model tool calls bind late to the current client, and reconnect and retry once only when the session expires or the connection closes; MCP App calls pin the connection identity and generation and do not retry.
- Subscription intent comes only from MCP App instances on the host; the adapter records the remote confirmation on the current client and does not replay old subscriptions after a reconnect.
