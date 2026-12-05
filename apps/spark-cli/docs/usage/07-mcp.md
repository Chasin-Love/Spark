# 07 · MCP

MCP provides external tools for the CLI. The run config uses `mcp.servers`, and each server must declare a transport type. First make sure `features.mcp` is enabled.

## Config example

```json
{
  "features": { "mcp": true },
  "mcp": {
    "servers": {
      "example": {
        "type": "stdio",
        "command": "node",
        "args": ["/absolute/path/to/mcp-server.mjs"],
        "enabled": true,
        "timeoutMs": 30000
      }
    }
  }
}
```

`mcp-server.mjs` should be a service that conforms to the MCP protocol, not an ordinary script that outputs JSON. The stdout of a stdio service is dedicated to the protocol, and diagnostics are written to stderr. The program corresponding to `command` and its dependencies must be installed on the target machine; the SEA artifact of the CLI does not automatically provide a Node command for external scripts.

A remote service can use `type: "http"`, together with `url`, optional `headers`, `oauth` and `timeoutMs`; the old SSE transport uses `type: "sse"`. For protocol selection `protocolVersion` supports `auto`, `legacy`, `2026-07-28`, and should be set explicitly only when service compatibility requires it. For the exact fields see the [config schema](../../packages/adapters/src/config/schema.ts).

The user config of a server with the same name takes precedence over the project config. When locating "I changed the project config but it did not take effect", first check whether the user config and plugins also declare that service.

## Verification and evaluation

Test the connection, schema and return results with a minimal side-effect-free tool. Check the actual tool name in the request, and do not judge success merely because the model claims it "can access MCP". Common names contain the `mcp__` prefix; a plugin service may add a namespace, and the result registered in this run is authoritative.

A tool being registrable does not mean authentication is complete, nor that it has execution permission. A non-interactive task should complete the required credential config in advance; a service that requires user interaction during authorization cannot be directly regarded as batch-ready.

MCP visibility, tool filtering and permissions are different layers. When removing an MCP tool, record the full name; to disable this capability entirely you can turn off `features.mcp`, and check whether plugins, the browser or other tools still provide an equivalent channel.

The evaluation records the service version, the tool schema and the necessary non-sensitive config. Keys, Authorization headers and OAuth credentials do not go into the dataset.
