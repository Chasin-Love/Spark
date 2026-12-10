# Built-in Online Release Chain Re-review (2026-09-11)

> Nature: code facts and runtime verification; this round does not modify product code. The implementation entry is [Todo127](../steps/todo-127-builtin-online-release.md).
>
> Baseline: `af5843586b`, Builtin revision 19. The freshness check flagged local staging 5 commits behind origin/staging; the Provider, Provider Node, Services download entry and CLI startup implementations reviewed here were compared with the remote, no differences. This round does not substitute merging the latest code; re-check before implementation.

## 1. Summary

The transport and cache foundation has reuse value, but "written before" or "old unit tests pass" cannot currently be taken as online release being reliable. Three problems confirmed: new field not wired in, Standalone updates not taking effect, App body timeout ineffective; refresh scheduling and release acceptance also need completion. No reason found to redo the Provider domain architecture or add persistence schema.

## 2. Live Production Test

Requesting `https://forge.z.ai/api/v1/client/configs?app_version=3.12.0&platform=linux-x86_64`, HTTP 200, business code 0:

```json
{
  "data": {
    "configs": {
      "builtin_provider_config_json": "https://cdn-forge.z.ai/forge/config/forge-builtin.json"
    }
  }
}
```

Unrelated fields omitted. The old `configs.forgeBuiltin` was not returned. Feeding the real response to the current `decodeForgeBuiltinClientConfigEnvelope` yields `null`.

CDN download HTTP 200, `Content-Type: application/json`, `schemaVersion: 1`, `revision: 19`; the current official `decodeForgeBuiltinRelease` succeeds, 17 templates, 8 built-in Providers, consistent with the repo file after normalization. `Cache-Control: max-age=31104000`, i.e. 360 days. The user confirmed every future release gets a new URL, not overwriting the same URL; the long cache itself is not an error to fix.

This only proves the production environment returns the correct URL for this version/platform combination; the test environment request failed, its config unproven. Not all server-side version/platform routing was verified, and no online fields were changed, uploaded or published.

## 3. Existing Chain

```text
App / Server Environment Host                 Standalone CLI entry
  Services.fetchForgeBuiltinRemoteRelease       fetchCliForgeBuiltinRelease
                    \                         /
                 old configs.forgeBuiltin decode
                              |
                   RemoteSynchronizer
            shared control file lease / TTL / failure backoff
                              |
             Source.applyRemoteRelease + file lock
              max revision / same-version content consistency
                              |
               atomically replace Active, notify config change
                              |
              ConfigService + Account Source
                              |
          Registry (both sources' Built-in versions must agree)
                     /                    \
             settings / model-select projection       ModelFactory
                                     new executions use the new config
```

Host-managed Workers receive the same Active file path via environment variables, reading/watching the file themselves; Account is delivered via the existing protocol. Standalone fetches remote config itself and derives Account from credentials. Phones attach to the target Host, not independently downloading, storing or assembling Built-in; SSH/WSL/Docker/Server keep the target Environment authoritative.

## 4. Confirmed Problems and Implementation Gaps

### R1: New Field Not Wired In, Production Response Treated as missing

- The Envelope decoder in `packages/provider-node/src/forge-builtin-release.ts` only takes `forgeBuiltin`.
- `packages/services/src/model-provider/forgeBuiltinRemoteConfig.ts` and `apps/spark-cli/packages/cli/src/provider-runtime-env.ts` both call this decoder after requesting client/configs once, with no URL download.
- Measured: the real production response decodes to `null`; the Synchronizer treats missing as a normal result, writes the next allowed refresh time, and reports no network error.
- Must fix: both ends share new field parsing, download and Release validation. A missing field may stay local; a present field with wrong type/invalid URL/download or decode failure must be distinguished from normal absence.

### R2: Standalone's Built-in Changed, Account Version Not Following, Registry Keeping the Old Version

- `apps/spark-cli/packages/bootstrap/src/app/process-provider-registry-runtime.ts:80` subscribes to credential changes to rebuild Account, with no corresponding Built-in change subscription.
- `packages/provider-node/src/provider-registry-runtime.ts:40` only builds the fail-closed snapshot of uninitialized Accounts at startup.
- `packages/provider/src/registry-service.ts:204` explicitly requires the Account's `basedOnForgeBuiltinRevision` to agree with Config; on disagreement it keeps the previous complete Registry
- Runtime repro: a temp file loads the real revision 19, start `NodeProviderRegistryRuntime`; only update the file revision to 20, read Config, then explicitly refresh Registry. Config is 20, Account and Registry still 19, refresh returns the old snapshot. The test relies on no timed waits or real accounts and proved the underlying stall; the Standalone production assembly subscription gap is separately confirmed by code.
- Same-class startup race: when a Built-in update happens between credential initialization and the background download, startup alignment also needs coverage, not only post-startup updates.
- Fix direction: Standalone, in the same lifecycle, serially rebuilds Account on Built-in and credential changes, derived from the real current credentials; recompute if the result is stale. With no account, a fail-closed snapshot based on the new Built-in must also be generated. The old Account must not be passed off as newly resolved by only changing revision; the login protocol is not redone.

### R3: App Request Timeout Does Not Cover Body Reading

- `packages/services/src/providers/api/nodeApiClient.ts:168` clears the internal timeout after `fetch()` returns a Response; `readApiJson` only then runs `response.json()`.
- Local HTTP service runtime repro: send response headers immediately, end the JSON body 220ms later, set `timeoutMs: 40`; the actual read succeeds about 228ms later instead of timing out. This shows the body phase lost that timeout protection.
- CLI's current `AbortSignal.timeout(15000)` still covers the Response body; App and CLI behaviors cannot be conflated.
- After the URL chain adds a second request, it is recommended that this feature's shared download boundary explicitly hold a cancel/timeout signal spanning response body consumption, and limit the download size. The whole fetch budget must match the 30s lease; do not stack two full 15s plus unlimited body reading.
- Do not use this to auto-refactor all ApiClient calls; the minimal fix on the Built-in download path comes first, the general fix's impact assessed separately.

### R4: TTL and Backoff Are Not Automatic Scheduling, and Success Does Not Equal Registry Applied

- `NodeProviderConfigRuntime.start()` only triggers one background refresh; the settings page triggers a forced refresh via `useModelProviders → ProviderSettingsService → refreshSources`.
- Standalone `prepareCliProviderRuntimeEnv` is also a single background refresh, disposing Source/Synchronizer on completion; one cannot claim long-running support by adding an unowned timer onto that ended object.
- `nextEligibleAt` only constrains when someone next calls refresh; it does not wake itself. Failure backoff likewise; after a missing field writes a success TTL, the current process does not auto-retry either.
- App `AccountProviderService` subscribes to config changes and re-resolves, a more complete normal path than Standalone. But if the post-update Account rebuild fails, the old Account is kept; the next remote unchanged does not emit a config change again. So recovery verification must cover Account re-alignment, and timed repeated downloads cannot substitute dependency recovery.
- `applyRemoteRelease`'s updated only means Active is committed, not that all Workers/Registry have observed. A manual refresh may also be skipped because another process holds the lease. The existing UI needs no new state enum, but logs/tests must not treat these results as "effective on all ends".

## 5. Existing Mechanisms: Keepable, but with Clear Boundaries

| Area | Re-review result | This round's handling |
| --- | --- | --- |
| Release validation | Strict envelope, schemaVersion, non-negative safe-integer revision; Provider/Model parser validation; regex legality and CEL compilation already in the formal schema | Reuse directly, do not copy a schema |
| Atomic persistence | Compare inside the Active file lock, temp file atomic replace; Provider and Model replaced wholesale, no cross-source assembly | Keep, add integration coverage after URL download |
| Version comparison | Lower version stale; same version same content unchanged; same version different content rejected; startup same-version cache conflict falls back to bundled | Keep; content rollback releases a higher revision |
| LKG / bundled | Newest parseable candidate wins; corrupt, old schema, lower version can fall back to bundled; both candidates invalid is an error | No new empty-config or fake-success fallback |
| Environment isolation | Platform/App version/control-plane Endpoint split paths, revision carries source path identity | CDN URL is only this source's current transport address; changing URL does not change cache identity or clear historical revisions |
| Concurrent refresh | In-process in-flight merge, cross-process lease; force does not bypass a valid lease; final file lock+revision prevents regression | Keep. A lease is expirable dedup, not permanent exclusion; add two-phase slow request, takeover, late response regression |
| Exit / Endpoint | Existing disposed/Endpoint checks after download return and old-source dispose | Add download body, pre-commit and timer lifecycle verification; not claiming all switch timing covered |
| Change projection | Source→Config→Registry complete publish; Host Account changes notify Workers via protocol; Workers watch Active | Existing unit tests on Linux; real desktop/phone, multi-process cross-platform still need acceptance |
| Personal / execution | The online source belongs to the same Built-in candidate, Personal wins; created Models frozen | Do not rewrite selection, history or running models; later-created executions resolve the new config normally |

### Validation Capability Limits: Not a Newly Found "Design Violation"

Runtime repro: from the real release, delete the three rule groups general Model/Model+API/Site, keeping template lists and exact enablement, using a higher revision. `decodeForgeBuiltinRelease` still succeeds, `applyRemoteRelease` returns updated and writes to disk; after parsing GPT-6, `validateComplete()` reports 2 missing items. So **parseable does not equal model usable**; such content would replace Active instead of auto-restoring the previous version.

This matches the [Todo19 historical adjudication](../steps/todo-19-forge-builtin-release-integrity-validation.md): the first version of remote sync adds no client business integrity validators and does not inject fake accounts or API Keys to validate the whole Registry. This round does not quietly restore the deprecated Todo19, and does not reject public config per the current Personal/account rules.

This release must run the existing real Built-in integrity/rule/request tests on the final file before upload, adding the two-phase download acceptance this feature needs; do not hardcode tests to only verify the repo file while actually uploading different content. Whether to add an independent release tool, a fully automated pipeline or client business gates in the future still needs separate adjudication. Config business errors cannot promise auto-rollback; the current recovery is a corrective release at a higher revision.

## 6. Runtime Verification and Limits

| Evidence | Result |
| --- | --- |
| Production client/configs → CDN → official decoder → local file normalized comparison | Succeeded; the old Envelope returns null on the same response, see §2 |
| Root Vitest: Services download, Provider Node release/runtime, Services config runtime, Provider Registry Service | 5 files, 46 passed |
| CLI `tsx --test packages/cli/tests/provider-runtime-env.test.ts` | 4 passed |
| CLI's own Vitest: `packages/bootstrap/tests/process-provider-registry-runtime.test.ts` | 1 file, 10 passed |
| Temp Runtime, HTTP, missing-rule Release repro | Proved R2, R3 and the business integrity boundary respectively; no formal config or tests modified |

Root Vitest by default did not collect the CLI's two target files; the correct runner was then split out. Once, handing bootstrap's Vitest file to node:test caused a runner error; switching to CLI Vitest gave 10 passes, not attributed to a product defect. 60 existing tests passed in total; **none of them is the new URL chain acceptance**.

The repro temp script paths are `/tmp/builtin-review-repro.mts` and `/tmp/builtin-timeout-review.mts`; read-only on code, creating test state in the system temp directory and cleaning up, not touching user config. On implementation, turn the above scenarios into durable repo tests. Logs: `/tmp/builtin-online-full-review-tests.log`, `/tmp/builtin-online-cli-entry-review-tests.log` (standalone correct runner, 4 passed), `/tmp/builtin-online-bootstrap-review-tests.log`; the historical log of the wrongly mixed runner is `/tmp/builtin-online-cli-review-tests.log`.

No actual desktop/phone E2E, real cross-process updates, Windows/macOS file watchers, SSH/WSL/Docker/Server network verification done; no paid model requests sent, no online release executed. None of the above is claimed to have passed.
