# MCP STDIO Failure stderr Diagnostics

## Background

In user feedback `ZCT-2071437415552278528`, two MySQL MCP servers both failed with
`MCP error -32000: Connection closed`. That error only says the MCP stdio child process closed the
pipe; it cannot tell `npx`, server argument validation, environment variables, the network or a server crash apart.

The existing adapter already listens to stdio stderr, but stderr only goes to the debug log. Production log export excludes
debug by default, so the ticket has no raw error from before the MCP child process exited.

## Goals

- Keep the recent stderr tail of each stdio MCP child process.
- When `mcp.server.failed` occurs, output the recent stderr as a warn context field.
- stderr must be length-capped, so high-frequency stderr does not flood production logs.
- stderr must be redacted, so credentials like token, password, authorization are never written to logs.
- On successful connections, no extra warn-level stderr is output, keeping normal runtime logs quiet.

## Behavior contract

- Each stdio MCP server connection attempt maintains its own in-memory stderr buffer.
- The buffer keeps only a fixed-length tail, used to locate the last error before a startup failure.
- The debug-level `mcp.stdio.stderr` keeps outputting each chunk, but also uses the redacted text.
- The warn-level `mcp.server.failed` attaches the `stderr` field only when the buffer is non-empty.
- stdio env values are not logged; env is still passed only through child process launch arguments.

## Verification

- Unit tests cover that when a stdio MCP connect fails, the warn log contains the recent stderr.
- Unit tests cover that sensitive fields in stderr are replaced with `[Redacted]`.
- `pnpm typecheck` and `pnpm lint` serve as boundary checks.
