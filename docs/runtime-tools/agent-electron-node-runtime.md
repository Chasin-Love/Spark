# Spark Agent runs on the existing Node + compiled forge.cjs (desktop & remote)

## Core idea

Spark Agent used to ship a separate native binary `spark-agent` per platform (SEA: official Node + `forge.cjs` + TUI resources + official plugins), ~180MB per platform, **carrying its own Node**.

But on both desktop and remote, the environment running the agent **already has a Node**:

- **Desktop**: the Host runs in an Electron `utilityProcess`, `process.execPath` points to the Electron Helper, with Node 24.x built in (Electron 41).
- **Remote SSH/WSL/Docker**: the Source Server archive ships the target Node and runs the Server CLI/Core and `forge.cjs` with it.

So the agent has no need to carry another Node; it can just run the compiled artifact `forge.cjs` on the Node already there.

Key premise: **Spark Agent has no native NAPI plugins**: `ripgrep` is WASM/WASI, and the rest of the dependencies (cheerio / iconv-lite / jimp / ai-sdk / mcp-sdk / zod, etc.) are all pure JS. `forge.cjs` is a single-file esbuild bundle (everything inline except `@spark/tui`), the same across platforms; the `app-server` command path never loads `@spark/tui`, so the remote needs only this one file, no node_modules, and desktop does not bundle the TUI either.

Benefits: ~180MB → ~16MB per platform; one JS across platforms; one agent form for desktop/remote.

## How it runs

**Desktop** (`forgeAgentProcessManager.ts: resolveElectronRuntimeForgeAgentCommand`, gated on `process.versions.electron`):

```
process.execPath  <Electron Helper>
  args: [resources/glm/forge.cjs, app-server, --stdio]
  env:  { ELECTRON_RUN_AS_NODE: "1" }   // required, or the child is treated as a Chromium child and stuck in GPU init
```

**Remote**: the full archive puts `forge.cjs` into the immutable release's `runtime/`, and Server Core creates the Workspace Agent per the release manifest; loose files or wrappers are no longer deployed to `~/.spark/server/agents/glm/`.

## Implementation

**bundle target version** (`apps/spark-cli/packages/cli/scripts/build.mjs`)
The esbuild `target` drops from `node26` to **`node22`**, the lowest Node version across the two runtimes (remote v22.16). This guarantees the same `forge.cjs` uses no syntax unsupported by the target runtime on desktop Node 24 or remote Node 22.

**Desktop**
- `forge-agent-runtime.ts`: the descriptor gains `nodeBundleEntryFile: "forge.cjs"` + `resolveNodeBundleSegments()`.
- `providerRuntimeResolver.ts`: `findForgeAgentRuntimeNodeBundle()` locates `resources/glm/forge.cjs`.
- `forgeAgentProcessManager.ts`: `resolveElectronRuntimeForgeAgentCommand`, inserted between the monorepo dev and native-binary fallbacks.
- Packaging: `prepare:agent-bundle` (`prepare-agent-node-bundle.mjs`) builds the cli, stages `forge.cjs` into `bundled-agents/<platform>/glm/` and deletes the old native `spark-agent`; `prepare:runtime-assets` uses it in the local list in place of `prepare:glm`; electron-builder copies the whole `resources/glm` directory.

**Remote**
- `@spark/server-cli stage:remote-assets` generates the full archive for four platforms; `runtime/forge.cjs` shares one descriptor SHA identity with the Server CLI/Core.
- Desktop local download-then-upload and SSH direct download only change where the archive comes from; both end in `forge update --from-archive`.
- The legacy `prepare-prebuilds.mjs`, component manifest and loose-file deployment no longer enter the dev, CI or release chains.

## MCP stdio reuses the same Node

Stdio MCP servers launched by the desktop agent (plugins or user-configured, `command: "node"` / `"npx"`) fall back to the same Electron executable and the bundled npm (`resources/glm/node-runtime/npm`) when the user machine has no Node. The user's own node/npm/npx always wins. The shim directory, env var contract and known limits are in [mcp-node-fallback.md](../../apps/spark-cli/docs/design/v2/mcp-node-fallback.md).

## Verification

- `tsc -b packages/rpc packages/shared packages/services packages/server` passes; `oxlint` on changed files 0/0.
- The cli rebuilt successfully with `target node22` (dist/forge.cjs 15.7MB).
- Smoke: `node dist/forge.cjs app-server --stdio` starts under pure Node and keeps the stdio service up (clean exit 0 on stdin EOF), proving the compiled artifact runs without SEA and without Electron: the exact form the remote wrapper runs in.
- To do: one real SSH remote deploy + one real desktop packaging end-to-end conversation verification (involves the web-remote-control deploy chain, not verifiable locally against a real remote/CDN).

## Notes

`scripts/download-glm.mjs` (downloads the native binary) and the desktop `prepare:glm` script no longer enter the default chain; they stay as manual fallbacks, not deleted.
