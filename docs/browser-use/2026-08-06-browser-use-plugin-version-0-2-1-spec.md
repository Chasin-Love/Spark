# Browser Use Plugin 0.2.1 Version Sync Spec

> The current release version after this is consolidated to `0.3.0` by `2026-08-14-browser-use-plugin-version-0-3-0-spec.md`.

> Status: implemented and verified
> Date: 2026-08-06
> Baseline: `staging@1fdf1e658624`

## 1. Goal

Minimally upgrade the Browser Use official plugin release identity from `0.2.0` to `0.2.1`. This round only switches the version scope,
without changing the Browser API, skill guidance, UI, protocol or runtime behavior.

The following current-version fact sources must be unified to `0.2.1`:

1. workspace package `package.json`；
2. `.zcode-plugin/plugin.json`；
3. Bootstrap `OFFICIAL_PLUGIN_DEFINITIONS`；
4. SEA `officialSeaPlugins`；
5. `node_repl` MCP `serverInfo.version`。

`0.2.0` may only remain as a previous/stale cache fixture or an unrelated dependency version, never again as the Browser Use
current release version.

## 2. Impact Brief

### 2.1 Feature Summary

| Field            | Value                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------- |
| Developer intent | after pulling the latest staging, confirm Browser Use is `0.2.0` and upgrade to `0.2.1`                                                     |
| Capability       | `capability.browser-use-plugin-distribution`                                                                         |
| Change layer     | persistence + validation                                                                                             |
| Operating mode   | planning                                                                                                             |
| Primary seeds    | plugin package/manifest、Bootstrap official definition、SEA official assets、MCP server version、cache/version tests |
| Out of scope     | Browser command/runtime, skill guidance, UI, protocol, desktop/mobile delivery                                           |

### 2.2 UI Surface Matrix

| User scenario              | UI entry                          | Shared implementation           | Display/draft owner            | Default/inherit source                  | Validation/gating                                      | Commit action                       | Authority/persistence                                                 | Mode boundary                                         | Must remain isolated from                                               |
| -------------------------- | --------------------------------- | ------------------------------- | ------------------------------ | --------------------------------------- | ------------------------------------------------------ | ----------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------- |
| Using the built-in Browser Use after startup | Plugin settings / skill discovery | bundled official plugin seeding | no draft; the UI reads the discovery result | official definition + packaged manifest | package/manifest/Bootstrap/SEA/server version exactly aligned | seeded into the version-scoped cache at startup | `~/.spark/cli/plugins/cache/zcode-plugins-official/browser-use/0.2.1` | filesystem, SEA, Desktop and remote keep reusing the existing asset chain | Browser runtime, conversation stream, workspace identity, delivery kind |

### 2.3 Feature Relationships

| Rank           | From                     | Semantic edge   | To                            | Why inspect it                                         | Evidence                                         |
| -------------- | ------------------------ | --------------- | ----------------------------- | ------------------------------------------------------ | ------------------------------------------------ |
| must-inspect   | package/manifest         | versioned-by    | Bootstrap official definition | decides the filesystem seed cache path               | `official-plugin-definitions.ts`                 |
| must-inspect   | package/manifest         | embedded-by     | SEA official assets           | SEA only accepts an exact version match              | `sea-official-plugin-assets.mjs`, SEA build test |
| must-inspect   | plugin version           | identifies      | MCP server info               | the host needs to identify the actual Browser Use runtime | `tool-contract.ts`, MCP server test              |
| must-inspect   | current official version | persisted-to    | version-scoped cache          | `0.2.1` must become the current root of the marketplace partition | Bootstrap/Adapter tests                          |
| invariant-only | version bump             | must-not-change | Desktop/Web Remote delivery   | must not change the continuous/replayable or shared-host boundary | diff audit                                       |

### 2.4 State Owners And Commit Sinks

| State/fact               | Authoritative owner           | Commit/build sink    | Persistence/cache                      | Evidence               |
| ------------------------ | ----------------------------- | -------------------- | -------------------------------------- | ---------------------- |
| workspace plugin version | `package.json`                | workspace build      | package metadata                       | package file           |
| runtime plugin identity  | `.zcode-plugin/plugin.json`   | plugin discovery     | seeded cache manifest                  | manifest               |
| bundled current version  | `OFFICIAL_PLUGIN_DEFINITIONS` | filesystem seed      | official cache + marketplace partition | Bootstrap source/tests |
| SEA embedded version     | `officialSeaPlugins`          | SEA asset collection | embedded manifest then official cache  | SEA source/tests       |
| MCP runtime version      | `NODE_REPL_SERVER_VERSION`    | `serverInfo`         | runtime handshake                      | MCP server source/test |

### 2.5 Must-Preserve Invariants

| Invariant                                               | Proof needed                                     |
| ------------------------------------------------------- | ------------------------------------------------ |
| all five current-version fact sources are `0.2.1`                          | exact-version assertions + alignment tests       |
| with `0.2.0` and `0.2.1` caches coexisting, only the current partition loads | Adapter stale/current fixture                    |
| Browser Use required asset list unchanged and complete                      | Bootstrap/SEA asset tests                        |
| Desktop/remote asset staging behavior unchanged                             | existing runtime/remote asset tests + diff audit |
| no change to Browser runtime, protocol or delivery                          | source diff does not touch the corresponding implementation |

### 2.6 Codegraph Evidence

The current repo has no `.codegraph/` index; after codegraph explicitly refused the query, the fallback verification used
the seeds declared by the feature graph plus a depth-2 exact text scan.

| Seed                          | Direct callers / key path                                  | Depth | Interpretation                             |
| ----------------------------- | ---------------------------------------------------------- | ----- | ------------------------------------------ |
| `OFFICIAL_PLUGIN_DEFINITIONS` | `resolveOfficialPluginRoots`, Bootstrap plugin/cache tests | 2     | filesystem seed current version and cache path authority |
| `officialSeaPlugins`          | SEA asset collector, SEA build test                        | 2     | SEA embedded version authority                  |
| package/manifest              | Bootstrap/SEA alignment tests                              | 2     | mechanical release-identity loop                |
| `NODE_REPL_SERVER_VERSION`    | MCP server construction, server handshake test             | 2     | runtime serverInfo synced with package          |

### 2.7 Graph Delta And Questions

- Graph delta: update the current spec reference of `capability.browser-use-plugin-distribution`; capabilities, edges and code seeds
  are already complete, with no new product semantics.
- Graph drift candidate: the full-graph check found the existing `evidence.mcp-runtime-tests` still references the no-longer-existing
  `conversation-session-browser-use-iab-multisession.test.ts`; this stale seed predates this version upgrade and does not belong to the
  distribution capability, so this round only records it, leaving it to the corresponding MCP/E2E graph maintenance task.
- Open questions: none; the user explicitly asked to upgrade `0.2.0` to `0.2.1`.

## 3. Release and Cache Timing

```text
package / manifest / Bootstrap / SEA / serverInfo = 0.2.1
                              |
                              v
                    build/startup validation
                              |
                              v
           seed temp -> atomic promote -> browser-use/0.2.1
                              |
                 +------------+------------+
                 |                         |
        0.2.0 remains stale       marketplace partition
                 |                  points to 0.2.1 only
                 +------------+------------+
                              |
                  existing Browser runtime/delivery
              desktop-continuous | web-remote-replayable
```

## 4. Accepted Cases And Pruning

| Case ID | Setup                           | Action                  | Assertions                                                          | Evidence             | E2E status |
| ------- | ------------------------------- | ----------------------- | ------------------------------------------------------------------- | -------------------- | ---------- |
| BUV-021 | workspace current sources       | run alignment tests     | package/manifest/Bootstrap/SEA/serverInfo are all `0.2.1`           | config + unit        | not-needed |
| BUV-022 | `0.2.0` and `0.2.1` caches coexisting | discover plugins  | only the `0.2.1` current partition loads, no duplicate diagnostic     | Adapter unit         | not-needed |
| BUV-023 | filesystem/SEA asset collection | validate required paths | the server/client/docs/skills required assets are still complete | Bootstrap + SEA unit | not-needed |
| BUV-024 | source diff                     | inspect touched files   | no change to Browser command, UI, protocol, remote/continuous/replayable implementation | diff audit           | not-needed |

| Decision ID | Pruned combinations               | Guard/invariant                               | Representative coverage |
| ----------- | --------------------------------- | --------------------------------------------- | ----------------------- |
| PRUNE-021   | desktop/mobile Browser action E2E | this round does not change runtime, UI, protocol or delivery | BUV-021/023/024         |
| PRUNE-022   | all historical version arrangements | previous + current suffice to prove stale coexistence | BUV-022                 |

## 5. Planning Handoff

| Item            | Destination                                      | Status     |
| --------------- | ------------------------------------------------ | ---------- |
| Spec update     | this page + current runtime/plugin compatibility docs | complete   |
| Case catalog    | no Conversation E2E involved                          | not-needed |
| Coverage matrix | the BUV cases of this page                       | complete   |
| E2E handoff     | the deterministic version/asset contract is enough | not-needed |

## 6. Verification Record

| Verification item                 | Result                                                                                                |
| ----------------------------------- | --------------------------------------------------------------------------------------------------- |
| Red phase                           | the Bootstrap, SEA Browser Use and MCP server exact-version contracts all read the old `0.2.0` and failed as expected |
| Bootstrap plugin/cache tests        | 2 files / 39 tests passed                                                                             |
| Adapter stale/current cache test    | 1 passed，46 skipped                                                                                |
| Browser Use plugin tests            | 6 files / 32 tests passed                                                                             |
| SEA Browser Use version/assets test | 1/1 passed; package/manifest/SEA all `0.2.1`, required asset list complete                            |
| Desktop runtime asset scripts       | 39/39 passed                                                                                          |
| Remote official plugin assets       | 77/77 passed                                                                                          |
| Browser Use plugin build            | passed, build identity `@spark/browser-use-plugin@0.2.1`                                                |
| CLI workspace typecheck             | 23/23 tasks passed                                                                                    |
| root repo `pnpm typecheck`          | passed                                                                                                |
| root repo `pnpm lint`               | 0 errors, 36 pre-existing warnings                                                                    |
| Feature graph check                 | node/edge/doc structure passed; found 1 pre-existing stale code seed unrelated to this round, recorded in Graph Drift Candidates |
| old-version rescan                  | Browser Use `0.2.0` remains only as a stale cache fixture and the migration note of this page; other hits are unrelated fixtures |

Supplement: the SEA all-plugin alignment test is still blocked by the pre-existing
`restore-legacy-sessions` drift on the latest staging (package/manifest `0.1.1`, SEA manifest `0.1.0`); the standalone Browser Use
SEA contract has been split out and passes, and this round does not modify that plugin out of scope.
