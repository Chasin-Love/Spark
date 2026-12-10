# CUA Dev node_repl SDK runtime asset loop

## Goals

CUA no longer has its own MCP launcher. Desktop Dev only seeds the CUA SDK, Skill and on-demand docs, reusing
the shared `node_repl` MCP common to Browser Use and Computer Use (with only the `js` tool).
The native Helper, frame registry, kill switch, input hold and `possibly_sent` are still held by the shared-host
`CuaControlPort`; the phone side can only attach to an existing host.

```text
pnpm dev:desktop
  |
  +-- stage Browser node_repl runtime (the only MCP server)
  +-- stage zcode-cua SDK/docs/skill (no mcpServers entry)
  `-- build Agent bundle and filesystem seed
          |
          v
      node_repl MCP (3 model tools)
          |
          `-- Worker bootstrap -> agent.computerUse -> local bridge
                              -> CuaControlPort -> BrokerClient -> Helper
```

With no broker/permission, the SDK returns an explicit unavailable; it never starts another
Helper/CUA runtime on the relay, the phone side or per session. Desktop uses `desktop-continuous`, phone uses `web-remote-replayable`.

## Asset and state boundaries

| Fact | Authoritative owner | Artifact/check |
| --- | --- | --- |
| CUA SDK | `@spark/cua-plugin` | `scripts/computer-use-client.mjs` + `scripts/check-sdk.mjs` |
| CUA docs and Skill | producer plugin | `docs/computer-use.md`、`skills/computer-use/SKILL.md` |
| node_repl MCP | `@spark/browser-use-plugin` | `dist/mcp/server.js` + `scripts/computer-use-client.mjs`（shared host runtime） |
| CUA runtime/session/frame | shared-host `CuaControlPort` | `createComputerUseRuntime()`; isolated by `workspaceKey`/`remoteSessionId`/`sessionId` |
| native capability | CUA Helper + TCC | broker token、frame freshness、kill switch、input cleanup |

## Constraints to keep

- A new session's model tool projection has only `mcp__node_repl__js`; the old `mcp__computer-use__*` config and the deleted
  `js_reset` / `js_add_node_module_dir` are dropped at bootstrap; historical transcripts are read-only replays only.
- Every `js` Worker re-bootstraps the SDK, but never destroys the shared-host CUA runtime or frame state.
- node_repl bridge requests must carry `workspaceIdentity`, `workspacePath`, `workspaceKey`,
  `sessionId`、`remoteSessionId`、`turnId`、`traceId`、`clientMode`、`deliveryKind`；subagent
  failing closed at the bridge entry.
- Broker credentials are injected only into the trusted shared node_repl; the plugin host no longer accepts the old CUA argv socket entry.

## Acceptance cases

| Case | Verification |
| --- | --- |
| SDK 30-method contract | the producer manifest/schema matches the SDK method union one to one |
| Worker rebuild | repeated `node_repl js` calls can re-bootstrap, CUA runtime/session state preserved |
| Image results | the SDK feeds CUA image blocks into the generic `nodeRepl.emitImage`, never turning base64 into text |
| No broker/permission | returns unavailable/permission error, never starts a standalone MCP/Helper |
| Remote boundary | desktop continuous and web remote replayable share the attachment, never putting CUA state into the relay/snapshot |
| History | old `mcp__computer-use__*` is viewable but cannot be re-executed or re-injected |

## Related implementation

- `apps/spark-cli/packages/browser-use-plugin/src/cua-bridge.ts`
- `apps/spark-cli/packages/browser-use-plugin/src/mcp/cua-broker.ts`
- `apps/spark-cli/packages/browser-use-plugin/src/mcp/server.ts`
- `apps/spark-cli/packages/spark-cua-plugin/scripts/computer-use-client.mjs`
- `apps/spark-cli/packages/bootstrap/src/app/built-in-node-repl.ts`
- `docs/cua/2026-08-24-cua-node-repl-sdk-migration-spec.md`
