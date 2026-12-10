# MCP Default-Unreachable Test Servers

## Background

On the MCP settings page, toggling a server on once showed an unreachable server as green initially, only turning red after the real connection failed. To reproduce that state transition reliably, we need Spark Agent MCP servers that are enabled by default but cannot connect, covering HTTP connection failure and STDIO process start failure respectively.

## Config Location

The test config is written to the user-level Spark Agent MCP config:

```json
{
  "mcp": {
    "servers": {
      "forge-unreachable-http-test": {
        "type": "http",
        "url": "http://127.0.0.1:9/mcp",
        "timeoutMs": 3000
      },
      "forge-unreachable-stdio-test": {
        "type": "stdio",
        "command": "forge-mcp-stdio-server-that-does-not-exist-for-test",
        "args": [],
        "timeoutMs": 3000
      }
    }
  }
}
```

Notes:

- Do not write `enable: false`; keep them enabled by default to observe the initial state and the state change after connection failure.
- The HTTP test item uses `127.0.0.1:9`; requests only hit the local loopback address, never the external network.
- The STDIO test item uses a nonexistent command name, expected to trigger a process start failure.
- If local port 9 is occupied, switch the HTTP test item to another unlistened local port.

## Expected Verification

1. Start the desktop app and open Settings -> MCP Servers.
2. `forge-unreachable-http-test` and `forge-unreachable-stdio-test` should appear in the Spark Agent MCP list.
3. Toggling either server on or refreshing MCP state should not stay green connected for long.
4. After the real connection completes it should show failed/error with the error message kept; the STDIO test item's error should point to the command failing to start or not being found.

This config is for local diagnosis only and must not ship as a default product config.
