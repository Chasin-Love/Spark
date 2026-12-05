# Browser Use Plugin 0.4.1 Version Sync Spec

> Date: 2026-08-26  
> Status: implemented and verified  
> Related change: allow `browser.evaluate` to perform page side-effect operations, removing the outdated "no side-effect code" description.

## 1. Version Decision

This change alters Browser Use's runtime behavior and model-visible docs: `evaluate` no longer executes read-only; page writes, submits and other side effects are the caller's responsibility. So it ships as patch version `0.4.1`, preventing existing official plugin caches and SEA assets from serving the old behavior under the `0.4.0` identity.

## 2. Version Source of Truth

The following five places must stay exactly consistent:

1. `apps/spark-cli/packages/browser-use-plugin/package.json`；
2. `apps/spark-cli/packages/browser-use-plugin/.zcode-plugin/plugin.json`；
3. Bootstrap `OFFICIAL_PLUGIN_DEFINITIONS`；
4. SEA `officialSeaPlugins`；
5. MCP `NODE_REPL_SERVER_VERSION`。

Tests cover both the official cache path and version alignment assertions, preventing changing only the package or only the packaging manifest.

## 3. Release and Cache Chain

```text
package / manifest / Bootstrap / SEA / serverInfo = 0.4.1
                         |
                         v
 filesystem / SEA / Desktop / remote official assets
                         |
                         v
 seed temp -> atomic promote -> browser-use/0.4.1
                         |
                         v
 the evaluate page side-effect capability takes effect together with the latest docs
```

## 4. Compatibility Boundaries

- `evaluate` allows page side effects, but the host keeps unified side-effect auditing and log classification.
- The desktop continuous link and Web remote replayable link do not change delivery semantics because of the version bump.
- `0.4.0` may remain as an old cache; official discovery should only point to `0.4.1`.

## 5. Verification

- Browser Use plugin, Bootstrap, Adapter stale/current cache and SEA version alignment tests pass.
- Root repo `pnpm typecheck` and `pnpm lint` pass; lint keeps only the repo's existing warnings.
