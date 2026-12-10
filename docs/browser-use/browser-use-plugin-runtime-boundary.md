# Browser Official Plugin Runtime Boundary

## Background

`browser-use@zcode-plugins-official` is a Spark official plugin. Its manifest still only declares `skills` and does not extend the plugin schema.

The goal is to make the browser-use plugin's enable/disable state control the model-visible browser guidance/bridge, while making the relationship between the stateless
`node_repl` MCP frontend, the browser client and the plugin's physical asset carrier clear:

the browser-use package is the physical distribution carrier of these runtime assets; `enabled === false` only turns off the skill/bridge,
and does not hand the host node_repl identity over to third-party plugins.

- With `browser-use@zcode-plugins-official` enabled: sessions use Browser Use through the host's stateless `node_repl` `js` tool.
- With the plugin disabled or uninstalled: the host `node_repl` identity can still be retained by the runtime, but the browser-use skill does not enter skill roots,
  and there is no Browser bridge/runtime feature.

## Design

Arbitrary plugins are not allowed to self-declare high-privilege runtime capability through the manifest. Spark core only recognizes the official plugin id:

```text
browser-use@zcode-plugins-official
```

bootstrap reads `PluginLoadOutcome.plugins` after plugin resolution completes, and only when that official plugin is `enabled === true` does it write to `AgentRuntimeConfig.runtimeFeatures`:

```ts
{
  browserUse: true,
  browserDocumentationRoot: "<browser-use plugin>/docs"
}
```

`node_repl` is registered by the host built-in MCP config, no longer implicitly enabled by `browserControlPort`; the Browser
bridge requires both `runtimeFeatures.browserUse` and the host-injected `browserControlPort`. The MCP frontend keeps no
conversation or JavaScript kernel state; browser continuity continues to be maintained by the existing session-scoped BrowserControl/tab
owner. This way desktop browser view / CDP / the protocol bridge can stay in core and remain dormant.

## What Stays in Core

- The `interaction/browserExecute` protocol and the shared browser-use command/result schema.
- The browser view, CDP, IPC and tab display logic of Desktop main / host / renderer.
- The single-call execution engine, permissions, timeout and image-result formatting inside the `NodeReplSession` one-shot worker.
- The `browser-client` object-graph implementation.

These parts are either cross-process infrastructure or high-privilege execution surfaces, not dynamically declared by an ordinary plugin manifest.

## REPL Publish Dependency Boundary

`@spark/core/repl` is the standalone public entry of `NodeReplSession` and its types, directly reusing the existing execution engine;
the MCP server's core dependency can only enter `core/repl`, and must not pull in the Agent, tool registry, Subagent or workflow compiler through `@spark/core`;
the core umbrella entry keeps its original exports, compatible with existing callers.
The standalone `browser-client.mjs` continues to provide the browser object graph through `@spark/core/browser-client`.

The App's Electron Node mode, the ordinary Node CLI and the SEA built-in Node share the CLI entry's lightweight plugin-host branch:

```text
main → environment cleanup / SEA tool preparation → plugin-host auth → MCP server → one-shot Worker
                              └ ordinary CLI command → Provider preparation → run / Agent Runtime
```

`__zcode-plugin-host` must branch off before importing the generic `run.ts` and the Provider initialization modules. The REPL subprocess
does not evaluate the Agent Runtime, tool registry or workflow modules; those modules continue to be used by the parent Agent owning the conversation.
It reuses the original plugin-host credential check, argv passthrough and exit owner: auth failure is rejected before import, a successful MCP
keeps living on stdio, and initialization failure is still closed out by the existing watchdog. Plugin arguments do not trigger Provider initialization.
The regression test must actively throw when the business entry is evaluated, and prove the plugin-host of the ordinary and the compressed CLI can still load plugins normally.
The startup layer reads environment handling, identity constants and SEA tool descriptions through `@spark/shared/runtime-env`, `@spark/shared/mcp`,
`@spark/shared/runtime-tool-runtime` and the existing `@spark/contracts/plugins`,
avoiding unrelated schema initialization from umbrella entries. All entries point at the original files,
and broker credential capture stays the only state held by the same module, without duplicating validation or environment implementations.

The MCP server reads the JS tool schema through `@spark/contracts/tools/node-repl`, and MCP result metadata constants through
`@spark/contracts/mcp`; the browser bridge reads the existing broker protocol through
`@spark/shared/node-repl-browser-broker`. It is forbidden to evaluate
the contracts/shared umbrella entries for these few definitions, avoiding every MCP process and one-shot Worker initializing unrelated business schemas.
These public sub-entries point directly at the original files, keeping the single fact source of validation, tool descriptions and return formats.

This boundary does not change MCP tools, one-shot Workers, module-directory isolation, timeout/cancellation,
the browser broker, result formats, permissions, or the desktop continuous / mobile replayable delivery contract.
Acceptance reuses the real bundle's MCP handshake and Worker isolation tests, and checks the build dependency graph does not contain the business modules above.

## Host and Plugin Responsibilities

Spark keeps using the host `node_repl` tool identity after MCP `2026-07-28`; the official browser-use plugin carries
the frontend bundle and browser-client/docs/skills assets. The protocol bridge and desktop CDP execution chain stay in the host;
with the plugin disabled there is no Browser Use skill/bridge, and no separate `browser_use` tool set is created.

## Acceptance

- With the official browser-use plugin enabled by default, a desktop session can see `mcp__node_repl__js` and the `control-browser`
  skill; no `mcp__browser_use__*` appears, nor the removed `js_reset` / `js_add_node_module_dir`.
- After explicitly disabling `browser-use@zcode-plugins-official`, new sessions no longer offer the `control-browser` skill or
  `agent.browsers`; the host may keep `js` as the single node_repl tool identity for config compatibility, but the model-facing text stays limited to
  the two official capabilities Browser Use and Computer Use, and it must not be reshaped into a generic JavaScript tool.
- Even if the host still injects `browserControlPort`, without the browser-use runtime feature no Browser bridge is injected;
  the node_repl identity is not taken over by third-party config because of that.
- A pure CLI without an explicit `--browser-use=headless` has no browser host and does not inject `agent.browsers`.
- When a pure CLI explicitly enables headless, the CLI adapter injects a real managed `cdp` BrowserControlPort; the backend is discoverable
  only after the Chromium handshake completes. This path keeps using the official plugin's skill/client and the host node_repl MCP,
  and cannot be bypassed into `agent-browser` or another model tool set.
- Spark app-server does not consume CLI managed headless arguments; Desktop/Web Remote keep using the shared-host injected
  BrowserControlPort, and cannot start a separate browser runtime for phone or protocol sessions.
