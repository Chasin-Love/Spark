# Browser Use Plugin 0.3.0 version and recording-asset sync spec

> Date: 2026-08-14
> Status: implemented and verified
> Related capabilities: `capability.browser-use-plugin-distribution`, `capability.browser-webview-video-recording`

## 1. Goal

After Browser Use added the IAB WebView recording API, the official plugin's publish identity upgrades from `0.2.1` to `0.3.0`.
The recording protocol, Browser client, model docs, and MCP serverInfo belong to the same publish unit; package, manifest,
the official seed, SEA, and the MCP runtime must never expose different versions.

These five current version sources of truth must uniformly be `0.3.0`:

1. `apps/spark-cli/packages/browser-use-plugin/package.json`；
2. `apps/spark-cli/packages/browser-use-plugin/.forge-plugin/plugin.json`；
3. Bootstrap `OFFICIAL_PLUGIN_DEFINITIONS`；
4. SEA `officialSeaPlugins`；
5. MCP `NODE_REPL_SERVER_VERSION`。

The root app version, other private workspace package versions, and the lockfile are outside this plugin version boundary.

## 2. Publish and cache chain

```text
package / manifest / Bootstrap / SEA / serverInfo = 0.3.0
                         |
                         v
 filesystem / SEA / Desktop / remote official assets
                         |
                         v
 seed temp -> atomic promote -> browser-use/0.3.0
                         |
                         v
 marketplace partition points only to 0.3.0
```

`0.2.1` may coexist with `0.3.0` as a stale cache, but discovery may only load the
`0.3.0` the official partition points to, must not produce a duplicate diagnostic, and must not reuse the old version's seed marker.

## 3. Recording doc asset contract

`docs/documents.json` exposes `docs/recording.md` via lookup name `recording`. Therefore
`docs/recording.md` must join the following integrity checks, not just rely on recursive directory copying:

- Bootstrap `OFFICIAL_BROWSER_USE_REQUIRED_SEED_PATHS`；
- SEA `browserUseRequiredRuntimePaths`；
- Desktop `prepare-agent-node-bundle.mjs`；
- remote `prepare-prebuilds.mjs`；
- Server `REMOTE_AGENT_OFFICIAL_PLUGIN_REQUIRED_RELATIVE_PATHS`。

When the recording doc is missing, the filesystem seed, SEA build, or remote asset reuse checks must fail, never producing a broken official plugin
where "the API is registered but the lookup doc does not exist".

## 4. Case Planning

| Case ID | Setup | Action | Assertions | Evidence |
| --- | --- | --- | --- | --- |
| BUV-030 | Five version sources of truth | Run the version alignment test | All exactly equal `0.3.0` | Bootstrap, SEA, MCP unit |
| BUV-031 | `0.2.1` and `0.3.0` caches coexisting | discover plugins | Only `0.3.0` loads, no duplicate diagnostic | Adapter unit |
| BUV-032 | Browser Use source missing `docs/recording.md` | filesystem/SEA seed | The integrity check rejects the incomplete asset | Bootstrap, SEA unit |
| BUV-033 | Desktop/remote runtime asset scripts | Check the required-path contract | `docs/recording.md` exists on both local and remote paths | Desktop, Server unit |

## 5. Completion bar

- The five version sources of truth and the explicit version assertions uniformly say `0.3.0`;
- The current cache fixture uses `0.2.1` as stale and `0.3.0` as current;
- All five publish asset chains treat `docs/recording.md` as required;
- Browser Use, Bootstrap, Adapter, SEA, Desktop, and Server targeted tests pass;
- `pnpm typecheck` and `pnpm lint` pass.

## 6. Verification results

| Item | Result |
| --- | --- |
| Browser Use plugin | 6 files / 32 tests passed |
| Bootstrap plugin distribution | 2 files / 41 tests passed |
| Adapter stale/current cache | 1 file / 66 tests passed |
| SEA Browser Use release/alignment | 2 tests passed |
| Desktop + Server runtime assets | 2 files / 116 tests passed |
| `pnpm typecheck` | passed |
| `pnpm lint` | 0 errors; repo's pre-existing warnings unchanged |
