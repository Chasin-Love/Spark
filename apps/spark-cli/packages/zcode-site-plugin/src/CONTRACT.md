# zcode-site-panel

The Sites panel (UI plugin) bundled with the zcode-site plugin: the plugin MCP server (`server/`) wraps the `/api/v1/sites/*` of zcode-server into resources the panel can read and two write tools, and the panel page (`ui/`) renders with the official `@modelcontextprotocol/ext-apps`. For the spec see [docs/site/sites-panel.md](../../../../../docs/site/sites-panel.md).

Invariants:

- The model cannot see it: all tools carry `_meta.ui.visibility: ["app"]`, and the server returns no instructions. The Agent operates sites only through Skill + CLI.
- Reads go through resources, writes go through tools. The resource URI starts with the plugin name and the path matches REST, letting through only the read interfaces and query parameters in the contract; writes are only the two tools rename and badge, through the host's existing approval chain.
- Identity is taken only from the header the host attaches to each message `_meta["com.zcode/official-mcp-auth"]`, and is never cached, persisted or logged; without an identity header no request is sent. A 401 is not retried.
- The request origin uses the same rule as when the host validates the official MCP target (`resolveRuntimeSparkEndpointOrigin`).
- The build always produces `SITES_PANEL_OUTPUTS`, and the official plugin definitions and the three packaging manifests all list them as required assets; when the artifact paths change these places change together. The artifacts are self-contained and read no `node_modules` at run time.
