# Browser Use Plugin 0.1.3 Version Sync Spec

> Historical spec: the version sync contract of `0.1.3` is complete; the current release version afterwards is
> converged to `0.3.0` by `2026-08-14-browser-use-plugin-version-0-3-0-spec.md`.

> Status: implemented, with release assets, docs and runtime contracts verified
> Date: 2026-08-02
> Baseline: `origin/staging@1203073aff`

## 1. Goal

The current release version of the Browser Use plugin is upgraded by the minimum amount from `0.1.2` to `0.1.3`, so that the
locator, action expected-effect and popup dual-registry atomic observation guidance already in staging enter the new official cache directory, preventing the old
`0.1.2` cache from continuing to be treated as the current bundled content.

All current version fact sources must be unified to `0.1.3`:

1. workspace package `package.json`；
2. `.zcode-plugin/plugin.json`；
3. Bootstrap `OFFICIAL_PLUGIN_DEFINITIONS`；
4. SEA `officialSeaPlugins`；
5. Bootstrap cache-path contract and SEA/version alignment contract;
6. Current Browser Use/Plugin compatibility docs.

Historical/migration tests may keep the old version, but must explicitly mark it as stale/previous cache, and must not be named current.

## 2. Impact Brief

### 2.1 Feature Summary

| Field | Value |
| --- | --- |
| Developer intent | Branch independently from the latest staging, bump the Browser Use plugin by the minimum amount to `0.1.3` and unify all version entry points |
| Capability | `capability.browser-use-plugin-distribution` |
| Change layer | persistence + validation + commit-effect |
| Operating mode | implementation-handoff |
| Primary seeds | plugin package/manifest、official definitions、SEA official assets、official cache tests |
| Out of scope | Browser command protocol, UI, desktop/mobile delivery semantics |

### 2.2 UI Surface Matrix

| User scenario | UI entry | Shared implementation | Display/draft owner | Default/inherit source | Validation/gating | Commit action | Authority/persistence | Mode boundary | Must remain isolated from |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Use the built-in Browser Use after startup | Plugin settings / agent skill discovery | bundled official plugin seeding | No local draft; UI reads the discovered plugin | `OFFICIAL_PLUGIN_DEFINITIONS` + packaged manifest | package/manifest/seed/SEA versions must be equal | Seeded into the version-scoped cache at startup | `~/.spark/cli/plugins/cache/zcode-plugins-official/browser-use/0.1.3` | Desktop filesystem seed and SEA seed use the same version; remote follows the existing runtime asset staging | conversation stream、workspace identity、browser tab runtime |

### 2.3 Shared And Divergent Behavior

| Concern | Shared across surfaces | Deliberately different | Why it matters for this change |
| --- | --- | --- | --- |
| Option source | package, manifest, Bootstrap and SEA all declare the same current version | Historical tests may declare a stale version | A diverged current version would stop the bundled plugin from seeding or make it still load the old cache |
| Validation | Bootstrap/SEA automation mechanically checks version consistency | The Adapter stale-cache test keeps both previous/current generations | Verifies both the release facts and the upgrade scene |
| Commit effect | Current assets are written to `browser-use/0.1.3` | Old version directories are not deleted proactively | Version directory switching makes the upgrade recoverable and does not break the old cache |
| Persistence/recovery | bundled marketplace partition points to the current cachePath | fallback scan is used only for old state missing a partition | The current authoritative partition must override leftover old directories |

### 2.4 Feature Relationships

| Rank | From | Semantic edge | To | Condition | Why inspect it | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| must-inspect | Browser Use package/manifest | versioned-by | Bootstrap official definition | filesystem seed | Decides the cache directory and marketplace version | `official-plugin-definitions.ts` |
| must-inspect | Browser Use package/manifest | embedded-by | SEA official assets | SEA build/startup | SEA accepts only manifest entries that exactly match the definition | `sea-official-plugin-assets.mjs`, `bundled-plugins.ts` |
| must-inspect | current official version | persisted-to | version-scoped cache | app startup | The new version must coexist with the old `0.1.2` but be the only current root | plugin adapter/bootstrap tests |
| must-inspect | Browser Use plugin assets | staged-by | Desktop, SEA, production remote, development remote | all packaged/dev modes | Every distribution chain must carry server/client/docs/skills together | staging source + asset tests |
| must-inspect | Browser included docs/API | guides | Node REPL persistent kernel | model executes examples across cells | included examples must be executable and reuse the canonical binding | browser manifest tests |
| invariant-only | plugin version and contract fixes | must-not-change | Browser command runtime/delivery | all modes | Does not change browser command or continuous/replayable semantics | Existing Browser Use tests |

### 2.5 State Owners And Commit Sinks

| State/fact | Draft/display owner | Authoritative owner | Commit command/service | Persistence/cache | Evidence |
| --- | --- | --- | --- | --- | --- |
| workspace plugin version | package metadata | `package.json` | build/package collection | workspace package | package file |
| runtime plugin identity | plugin manifest | `.zcode-plugin/plugin.json` | plugin discovery | seeded cache manifest | manifest |
| bundled current version | Bootstrap | `OFFICIAL_PLUGIN_DEFINITIONS` | `resolveOfficialPluginRoots` | official cache + marketplace partition | bundled plugin source/tests |
| SEA embedded version | SEA asset collector | `officialSeaPlugins` | SEA build | embedded manifest then official cache | SEA source/tests |

### 2.6 Must-Preserve Invariants

| Invariant | Surfaces/modes | Proof needed | Evidence |
| --- | --- | --- | --- |
| All four current version fact sources are `0.1.3` | filesystem + SEA | exact-version assertions + alignment tests | Bootstrap/SEA tests |
| `0.1.2` may appear only as a previous/stale historical note or fixture | migration tests | Exact repo-wide rescan and classification | `rg` audit |
| Browser Use is still a runtime-backed official plugin | desktop/SEA/remote assets | `dist/mcp/server.js` and the docs/client assets are still packaged | SEA asset tests |
| The development-mode remote asset hash and archive must include `scripts/browser-client.mjs` | SSH/WSL/Docker dev deploy | Changing the client script changes the dev asset identity, and the archive includes the client | remote deploy tests |
| bootstrap reuse cannot check only the server | Desktop + production remote | Browser Use is rebuilt from source each time, or both server/client are proven fresh | runtime asset script tests |
| `overview.md` / `workflow.md` included examples run across cells | all Browser Use sessions | A real `NodeReplSession` runs the examples and verifies `globalThis.browser` | browser manifest tests |
| The API manifest and runtime `TabInfo` both declare the required viewport | all backends | API manifest v10 and the fallback/effective docs both contain `viewport: BrowserViewportSize` | browser manifest tests |
| Does not change continuous/replayable or the browser runtime | desktop/mobile | No protocol/UI/runtime diff | diff audit |

### 2.7 Codegraph Evidence

This environment has no Spark codegraph tool; per the skill rules use feature graph seeds + depth-2 `rg`/direct-caller
fallback。

| Seed | Query | Direct callers / key path | Depth | Interpretation |
| --- | --- | --- | --- | --- |
| `OFFICIAL_PLUGIN_DEFINITIONS` | direct callers | `bundled-plugins.ts` filesystem/SEA seed resolution、Bootstrap tests | 2 | Authority for the current official version and cachePath |
| `officialSeaPlugins` | direct callers | `collectSeaOfficialPluginAssets`、SEA build tests | 2 | Authority for the SEA embedded manifest |
| plugin `package.json` / manifest | text/config scan | Bootstrap/SEA alignment tests | 2 | Release content version fact |
| official cache path | text/test scan | Bootstrap resilience、Adapter stale coexistence tests | 2 | Upgrade and recovery evidence |

### 2.8 Graph Drift Candidates

| Candidate | Live-code evidence | Missing/stale graph relation | Proposed follow-up |
| --- | --- | --- | --- |
| Browser Use distribution/versioning | official definitions、SEA manifest、cache tests | The original graph had only the agent guidance capability, with no plugin release/cache capability | Add `capability.browser-use-plugin-distribution` and evidence edges |

### 2.9 Graph Delta

| Status | Node/edge | Semantic reason | Evidence | Action |
| --- | --- | --- | --- | --- |
| confirmed | `capability.browser-use-plugin-distribution` | The version decides the official seed, SEA matching and cache identity | User request + live source scan | Write to the feature graph |
| confirmed | distribution → build-release / agent-core / evidence | Release artifacts enter the agent runtime but do not change delivery | bundled/SEA source | Write typed edges |

### 2.10 Unresolved Questions

| Question | Candidate answers | Scope difference | Owner |
| --- | --- | --- | --- |
| none | "Minimum version number" means a semver patch bump from `0.1.2` to `0.1.3` | No minor/major compatibility change is introduced | User instruction + semver |

## 3. Release sequence

```text
package/manifest/Bootstrap/SEA = 0.1.3
                    |
                    v
          build / startup validation
                    |
                    v
seed temp directory -> atomic promote -> browser-use/0.1.3
                    |
                    v
 bundled marketplace partition points only to 0.1.3
                    |
        +-----------+-----------+
        |                       |
 old 0.1.2 remains stale    discovery loads 0.1.3
        |                       |
        +------ no duplicate ---+
```

## 4. Accepted Cases And Pruning

| Case ID | Setup | Action | Assertions | Evidence layers | E2E status |
| --- | --- | --- | --- | --- | --- |
| BUV-001 | workspace current version sources | run alignment tests | package/manifest/Bootstrap/SEA all are `0.1.3` | config + unit | not-needed |
| BUV-002 | cache holds both previous/current | discover plugins | bundled partition loads only `0.1.3`, no duplicate diagnostic | adapter unit | not-needed |
| BUV-003 | SEA asset collection | build manifest | The Browser Use entry is `0.1.3` and contains skill/docs/server/client | SEA unit/build | not-needed |
| BUV-004 | Development-mode remote deploy owns the Browser Use client script | Compute the dev asset hash and generate the official plugin archive | `scripts/browser-client.mjs` participates in the hash and copy; content changes do not reuse the old remote cache | server unit | not-needed |
| BUV-005 | included Browser docs enter the persistent Node REPL | Run the overview/workflow examples in order | canonical `globalThis.browser` persists across cells; `tabs.selected()` or a local browser alias is not used | core contract | not-needed |
| BUV-006 | bootstrap workspace has a leftover old runtime | Desktop/remote prepare the official plugin | Browser Use does not skip rebuild just because an old `server.js` exists; it can stage only after server/client/docs/skills all exist | build-script contract | not-needed |
| BUV-007 | Rescan of current runtime/API/docs facts | Generate effective documentation | `TabInfo.viewport`, RegExp, the node_repl physical carrier and the server version are consistent | contract + docs | not-needed |

| Decision ID | Pruned combinations | Guard/invariant | Product reason | Representative coverage |
| --- | --- | --- | --- | --- |
| PRUNE-001 | Run Browser E2E on each of desktop/web/mobile | No runtime/API/UI change | Version identity is verified by the deterministic packaging contract | BUV-001/003 |
| PRUNE-002 | All permutations of historical plugin versions | The bundled partition is the current authority | One previous + current pair is enough to verify stale coexistence | BUV-002 |
| PRUNE-003 | Run Browser action E2E once on each of desktop/mobile | This change does not touch Browser command, tab owner or delivery | Distribution and docs contracts are covered by deterministic unit tests | BUV-004..007 |

## 5. Planning Handoff

| Item | Destination | Status |
| --- | --- | --- |
| Spec update | This document + plugin compatibility/current runtime spec | complete |
| Case catalog | No Conversation E2E involved | not-needed |
| Coverage matrix | This document's BUV cases | complete |
| Decision backlog | None | not-needed |
| E2E handoff | Deterministic packaging/version contract is enough | not-needed |

## 6. Verification record

| Verification item | Result |
| --- | --- |
| Red phase | The Bootstrap exact version/cache-path and SEA exact version contracts failed as expected, with actual values all the old `0.1.2` |
| Bootstrap plugin/cache tests | 2 files / 38 tests passed |
| Adapter stale/current cache test | 1 passed，46 skipped |
| Browser Use plugin tests | 6 files / 29 tests passed |
| SEA build tests | 39/39 passed; includes version alignment, the complete asset list, and refusing to package when the Browser client is missing |
| Spark CLI workspace build | All 15 tasks succeeded |
| Browser Use plugin build | Passed, build identity is `@spark/browser-use-plugin@0.1.3` |
| Bootstrap plugin tests | 1 file / 30 tests passed; filesystem/SEA seed is refused when required Browser assets are missing, and a complete package seeds normally |
| Browser distribution and docs focused regression | core 16 + plugin 29 + desktop 38 + server 77 + SEA 39 all passed |
| Spark CLI workspace typecheck | 23/23 tasks passed |
| Root repo `pnpm typecheck` | Passed |
| Root repo `pnpm lint` | 0 errors, 36 existing warnings |
| Feature graph integrity | 150 nodes / 259 edges / 216 code seeds；no duplicate node/edge, dangling edge or missing code seed |
| Old version rescan | `0.1.2` remains only in this document's previous/stale notes and the Adapter stale-cache fixture; no old current source |

## 7. Post-0.1.3-release audit hardening contract

A full-chain review on 2026-08-02 found that although the version facts were consistent, the asset allowlist, included docs and current fact docs could still drift
independently. The completion conditions of 0.1.3 are therefore supplemented as follows:

1. The five chains Desktop, SEA, production remote, development remote and filesystem seed must all contain
   `dist/mcp/server.js`, `scripts/browser-client.mjs`, skills and effective documentation.
2. The development remote's content hash and copy must use the same allowlist; a change in `scripts` must change `.dev-version`,
   and continuing to hit the old remote cache is forbidden.
3. The Browser Use bootstrap artifact is a server/client pair. The bootstrap build must not reuse a leftover workspace just because `server.js` exists;
   Browser Use needs to regenerate the pair from the current source.
4. `overview.md` and `workflow.md` are the included docs visible to the model by default. Examples must uniformly write to
   `globalThis.browser`, must not use a local `const browser` that does not persist across cells, and must not bypass with `tabs.selected()` the
   full list → model observation → verified match → get/claim protocol.
5. API manifest v10, Skill, included docs, fallback, the current fact spec and the coverage matrix must uniformly state the real boundaries of
   `TabInfo.viewport`, cross-Realm `RegExp`, explicit screenshot artifact path and the host `node_repl`.
6. The serverInfo version of the `node_repl` MCP is synced with the Browser Use package version and mechanically checked by automation; keeping an unexplained
   independent `0.1.0` in source for the long term is forbidden.
7. SEA and remote must not treat only the Browser Use manifest or `dist/mcp/server.js` as the integrity marker; if any required path of server, client,
   API/docs and the two skills is missing, release must be refused or redeployment forced.
