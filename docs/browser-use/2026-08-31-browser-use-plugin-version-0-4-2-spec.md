# Browser Use plugin 0.4.2 version sync spec

> Date: 2026-08-31
> Status: implemented and verified
> Related change: let `node_repl` business failures surface to downstream analysis through standard MCP `isError` semantics.

## 1. Version decision

This change alters the failure result shape of the Browser Use MCP runtime. Failure results no longer use
`message-only` to hide the standard error flag, so it ships as patch version `0.4.2`, preventing the official plugin cache,
Desktop bundled assets or SEA artifacts from serving the new behavior under the `0.4.1` identity.

## 2. Version sources of truth

These five places must stay exactly consistent:

1. `apps/spark-cli/packages/browser-use-plugin/package.json`；
2. `apps/spark-cli/packages/browser-use-plugin/.zcode-plugin/plugin.json`；
3. Bootstrap `OFFICIAL_PLUGIN_DEFINITIONS`；
4. SEA `officialSeaPlugins`；
5. MCP `NODE_REPL_SERVER_VERSION`。

The version test must validate package, manifest, Bootstrap definition, SEA manifest and serverInfo together,
and cover the official cache path, preventing the source version, installed version and published artifacts from diverging again.

## 3. Publish and cache chain

```text
package / manifest / Bootstrap / SEA / serverInfo = 0.4.2
                         |
                         v
 filesystem / SEA / Desktop / remote official assets
                         |
                         v
 seed temp -> atomic promote -> browser-use/0.4.2
                         |
                         v
 standard MCP failure flag taking effect together with its runtime
```

## 4. Compatibility boundaries

- Does not modify existing protocols like `ToolResultPayload` and adds no `resultStatus`.
- `0.4.1` may remain as a historical cache; official discovery should only point to `0.4.2`.
- Historical changelogs and the `0.4.1` spec keep recording old version facts and are not rewritten as the new version.

## 5. Verification

- Browser Use plugin, Bootstrap cache and SEA version alignment tests pass.
- Root repo `pnpm typecheck` and `pnpm lint` pass.
