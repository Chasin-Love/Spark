# Official Plugin Version Sync Spec: node-repl-host / Browser Use 0.5.0 and Computer Use 0.6.0

> Date: 2026-09-17
> Status: implemented and verified
> Related change: Computer Use rebuilt on the node_repl SDK; the node_repl host split out of Browser Use into the standalone
> official plugin `@spark/node-repl-host`.

This spec covers three packages at once, because this time their list of version sources of truth **changed structurally**: of Browser Use's original
five sources of truth, the fifth, `NODE_REPL_SERVER_VERSION`, moved out with the host and became node-repl-host's own
record. The previous one-spec-per-version series `docs/browser-use/*-browser-use-plugin-version-*-spec.md` described only a
single plugin and cannot express ownership after the move.

## 1. Version Decisions

| Package | Old version | New version | Decision rationale |
| --- | --- | --- | --- |
| `@spark/browser-use-plugin` | 0.4.2 | 0.5.0 | The release unit's contents changed: the node_repl MCP server is no longer shipped by this plugin (`dist/mcp/server.js` left the seed manifest); the plugin now carries only skill, client runtime and docs. This is a change in what the artifact contains, not a defect fix, so minor. |
| `@spark/node-repl-host` | 0.4.2 | 0.5.0 | The host contract itself changed: split out of Browser Use into an independent seed unit, with its tool surface adjusted alongside Computer Use's node_repl SDK rebuild. It inherited Browser Use's 0.4.2 at the split; this release climbs the same minor step to 0.5.0. |
| `zcode-cua` / `@spark/cua-plugin` | 0.5.14 | 0.6.0 | The producer side is a breaking rebuild (`feat(cua)!`: tool surface, background input and observation surface restructured incompatibly); a patch number cannot let downstream distinguish old from new producer. |

node-repl-host and Browser Use sharing a number is **only a coincidence of common history**, not coupling: each bumps independently,
and `NODE_REPL_SERVER_VERSION`'s comment records this in place.

## 2. Version Sources of Truth

### 2.1 Browser Use (four places, manually maintained)

1. `apps/spark-cli/packages/browser-use-plugin/package.json`；
2. `apps/spark-cli/packages/browser-use-plugin/.zcode-plugin/plugin.json`；
3. The `browser-use` entry in Bootstrap `OFFICIAL_PLUGIN_DEFINITIONS`;
4. The `browser-use` entry in SEA `officialSeaPlugins`.

The former fifth place, `NODE_REPL_SERVER_VERSION`, no longer belongs to this plugin; it moved with the host to node-repl-host.

### 2.2 node-repl-host (five places, manually maintained)

1. `apps/spark-cli/packages/node-repl-host/package.json`；
2. `apps/spark-cli/packages/node-repl-host/.zcode-plugin/plugin.json`；
3. The `node-repl-host` entry in Bootstrap `OFFICIAL_PLUGIN_DEFINITIONS`;
4. The `node-repl-host` entry in SEA `officialSeaPlugins`;
5. `NODE_REPL_SERVER_VERSION` in `src/tool-contract.ts`, i.e. MCP `serverInfo.version`.

`dist-types/` is the declaration output of `tsc` and is not committed (same as browser-use-plugin). The package's `exports`
points straight at `src/*.ts`, and no consumer reads it; when it was committed, every src change dirtied the build output, and it easily lagged behind src.

node-repl-host is not a user-facing plugin: no skill, no marketplace listing, no icon, but it must always ship embedded with the release,
or there is no host to run whenever Browser Use or Computer Use is enabled.

### 2.3 Computer Use (machine-derived, **do not hand-edit**)

CUA's version source of truth is the `version` of workspace package `packages/spark-cua/package.json` (since 2026-09
CUA merged into the monorepo; the git SHA pin, `bump-zcode-cua-producer.mjs` and `upstream.json` were deleted, see
`docs/cua/zcode-cua-monorepo-migration.md`). The records below are written back by `check-version-coherence.mjs`;
hand-editing any one of them is judged drift by `--check`:

- producer `plugin/.zcode-plugin/plugin.json`；
- wrapper `package.json` and `.zcode-plugin/plugin.json`;
- the `computer-use` entry in Bootstrap `OFFICIAL_PLUGIN_DEFINITIONS`;
- each consumer (desktop / services / node-repl-host / core / adapters / wrapper) declaring its dependency on `@spark/cua`
  must use `workspace:*`.

`dist/` is not committed: the version is injected into the bundle via esbuild define `__SPARK_CUA_VERSION__`, so after changing the version number you must
rerun `pnpm build:cua` (run by root `prepare` and after CI install), or the local dist still carries the old version number.

## 3. Release and Cache Chain

```text
browser-use:     package / manifest / Bootstrap / SEA            = 0.5.0
node-repl-host:  package / manifest / Bootstrap / SEA / serverInfo = 0.5.0
computer-use:    workspace package -> wrapper / Bootstrap         = 0.6.0
                         |
                         v
 filesystem / SEA / Desktop / remote official assets
                         |
                         v
 seed temp -> atomic promote -> <plugin>/<version>
                         |
                         v
 the new runtime takes effect together with its version identity
```

Official cache directory names carry the version number, so a version bump seeds into a new directory; old directories may be kept as historical caches, but official
discovery should only point at the new version.

## 4. Compatibility Boundary

- No protocol changes, no changes to existing data shapes like `ToolResultPayload`; this change only alters version identity and its sync points.
- Historical version specs (`0.4.1`, `0.4.2`, etc.) keep recording old version facts; they are **not rewritten to new versions**.
- Browser Use's SEA entry comment previously hardcoded the then-current version number; this change makes it version-neutral wording, removing a redundant
  drift point (the document-skills entry's comment in the same file was neutral to begin with).

## 5. Mechanical Anti-Drift Checks

| Check | Coverage |
| --- | --- |
| `plugins.test.ts` "keeps every bundled plugin package, manifest, and seed version aligned" | compares package / manifest / Bootstrap definition per official plugin |
| `build-sea.test.mjs` "keeps SEA official plugin versions aligned with package and plugin manifests" | compares package / manifest / SEA manifest per SEA entry |
| `node-repl-host/test/mcp-server.test.ts` | pins `serverInfo.version` == this package's `package.json.version` |
| `check-version-coherence.mjs --check` | pins the whole CUA chain (workspace producer / producer manifest / wrapper / official definition / consumers' `workspace:*`) |

## 6. Verification

See this commit's verification record: producer-side typecheck / lint / unit tests; consumer-side
`pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, affected unit tests and CLI sub-
workspace unit tests.
