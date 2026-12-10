# MR, Version and Dynamic-Config Delivery

This page explains how template/model configuration is delivered; it does not authorize maintainers to auto-publish. Creating an MR, merging, releasing a version and changing the online config pointer are different actions, each keeping its own result and responsibility.

## Git and MR

The production config is the only editing source; the test config and necessary docs/tests go into the same MR. A content change uses a new revision; the two environment files keep the same revision, with content derived per environment. After a merge conflict, re-check the latest upstream revision; do not only resolve the text conflict while reusing a version number already taken by different content.

The MR description lists at least template and model additions/removals, default enable/disable, concrete capability/Map/URL differences, production/test derivation results, official evidence, real verification and gaps, old-instance/selection impact, delivery method and rollback plan. Content is organized into these five chapters:

| Chapter | What this domain should explain |
| ---------- | ------------------------------------------------------------------------------------------------------ |
| TL;DR | the concrete problem and the behavior after the change; real file count and added/deleted line counts |
| Goal | background, original behavior, the entry/models connected or fixed, design intent and acceptance conditions; a bugfix attaches root-cause evidence, feedback links and the working record of this directory |
| Scope of change | the actual changes to production/test config, code, tests, this directory's specs and inventory, plus non-goals |
| Verification | actual commands and results, the Key/region/plan/protocol matrix, unverified items; regression cases for a bugfix, evidence attached for interaction changes |
| Risk and rollback | old instances, personal overrides, target client versions, rollout method and recovery plan |

The commit title follows `<type>(<scope>): <subject>`, for example doc cleanup uses `docs(provider)`; content changes and pure docs are distinguished. File scale comes from `git diff --shortstat origin/staging...HEAD`, and the description contract follows the repo `zcode-mr` skill; never fabricate root causes, feedback links or verification results.

Create/update the MR with the repo `zcode-mr` tool: on a clean feature branch, first run `python3 .agents/skills/zcode-mr/scripts/zcode_git_workflow.py setup` to check authentication, write the five-chapter description into a temp UTF-8 file, then run `python3 .agents/skills/zcode-mr/scripts/zcode_git_workflow.py mr --description-file <description file> staging`. The tool keeps push hooks, finds same-source/target MRs and only creates one when missing. Check the real MR URL it returns; a generated prefill link alone is not a successful creation. Body changes of an existing MR also need updating through glab and verification. On authentication failure, keep the local work and never write credentials into the description or commands.

Plain directory changes go through a config MR; a new protocol, Access, Adapter, Logo asset or UI behavior needs the corresponding code and tests, and checks cannot be skipped as "just a model update". A change missing a Key clearly keeps the real-API to-be-verified items in the MR, default enabling follows the maintenance-scope principle, and a missing Key is not treated as an extra exception-approval item.

## Choosing a Delivery Method

| Situation | Delivery method and conditions |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Regular template/model maintenance | ship the full config with the product version, verifying the final package resources |
| Only uses fields, protocols and capabilities the target client already supports, and the catalog/rules genuinely need an early update | dynamic config may be evaluated; still from reviewed Git content and final-file verification |
| New Schema/Access/protocol, Adapter behavior, image assets or UI capability | deliver the client capability first; never just push JSON to old clients |
| Already-live content error | publish the corrected content with a higher revision; also fix the Git/in-package baseline, avoiding long-term divergence of the two chains |

The same `schemaVersion=1` does not prove every old client understands the new fields, values or Map. Before a dynamic update, confirm the actual decoder, Adapter and known behavior for the target product version/platform; never verify only on the dev branch. Gray rollout, version shunting, operator and permissions follow the actual control plane; this repo provides no one-click config publish/auto-rollback tooling you may assume exists.

## Shipping with a Version

1. The merged production source and the derived test source each pass their checks.
2. Build with the real `SPARK_ENV`, checking the revision, hash and target templates of the actual packaged/embedded content, not only the source. For environment-based source selection, Desktop/CLI/SEA/Server resource locations and cache requirements, see [Config Spec](./configuration.md) in this directory.
3. Record the product version containing the commit and the test/production artifacts, confirming the config the target Host adopts after installation; a valid cache with a higher revision may keep winning, so adoption cannot be inferred from a package upgrade alone.
4. Per this change, check new instances, existing inheriting instances, personal overrides and actual model requests. Record uncovered platforms/remote modes.

## Dynamic Rollout When Necessary

Existing clients use a two-stage download: the control plane `/api/v1/client/configs` returns `data.configs.builtin_provider_config_json` by app_version/platform, whose value is an HTTP or HTTPS download URL; the URL content is a complete Release. A missing field means no release this time and does not clear existing config.

```mermaid
sequenceDiagram
    participant M as maintainer/publisher
    participant C as control plane and CDN
    participant H as Host or standalone CLI
    participant R as Registry
    M->>M: verify Git content, target clients, final file and hash
    M->>C: upload a new versioned URL
    M->>C: after download comparison succeeds, update the corresponding environment/version pointer
    H->>C: fetch the URL and download the complete Release
    H->>H: verify the version and atomically update Active
    H->>R: publish the complete combination after Account and Builtin versions align
    M->>H: verify the adopted revision and actual newly created Model requests
```

Operation order:

1. Confirm the necessity, target client/platform, production or test environment, publish responsibility and authorization, recording the previous content and the recovery plan.
2. Prepare the final file from the Git content to deliver, run Decoder, integrity and this-change rule/request verification on that file, and record the hash. Production and test are verified and delivered separately; the two files of the same revision are not interchangeable.
3. Upload a **new URL**, verify the hash/complete content after download, then switch the corresponding control-plane pointer. Never overwrite a long-cached old URL, and never hand-edit JSON online to bypass Git.
4. Verify the actual client download result, Active revision, the complete Registry and the requests of subsequently created Models. A successful download is not successful adoption, and a page list change does not mean all callers updated.
5. Watch authentication, parameter rejection, tool flow and user feedback at the affected entries; recover per the boundaries below. Record adoption evidence and update the work-item delivery status.

Production, test, App Host and the standalone CLI share the downloader, all allowing HTTP / HTTPS; production delivery uses the maintainer-configured HTTPS address, and HTTP is kept for temporary testing and similar scenarios; the client does not force-split by environment. The URL allows no userinfo, follows no redirect and carries no account Token/Key; the total budget of the two requests is 20 seconds, and the body is capped at 10,000,000 actual bytes. Follow the [download implementation](../../packages/provider-node/src/zcode-builtin-download.ts); do not copy a publish client.

HTTP support is a client-code capability; you cannot lift the HTTPS restriction for old clients by modifying remote JSON; before publishing an HTTP address, confirm the supported range by client version. This round adds no environment switch and does not auto-switch protocols. An HTTP download failure keeps the valid local config, same as HTTPS.

Verification record before the merged tests were retired on 2026-10-28 (the related App unit tests are now retired; desktop E2E and CLI tests kept): the shared download boundary and failure-preservation suite, 28 items, and the standalone CLI Registry, 12 items, passed; a real HTTP socket covered body-timeout cancel and a subsequent successful download. Desktop BR117-F01 verified that after the HTTP download request actually arrived and returned 500, Team switching and Start model selection still succeeded. No config content or revision was changed, and the online download address was not switched.

## Effectiveness and Recovery Boundaries

- Startup picks the higher revision among compatible valid in-package/Active candidates; an online lower version is ignored, same version same content is unchanged, and same version different content is rejected. A startup cache-content conflict at the same number falls back to the in-package trusted candidate.
- Provider and Model rules are replaced as a whole; structural validity does not guarantee business correctness. A download failure keeps the baseline, and there is no promise that a wrong business config auto-rolls back.
- Host/standalone CLI own refreshing; checked once per minute. After a success, the download interval takes the first-hop response `clientConfigRefreshIntervalSeconds` (60-3600 seconds, default one hour), timed from this round, with a 5-second tolerance on expiry judgment, so a 60-second setting actually refreshes once per minute. Failures back off exponentially per minute up to one hour. A manual force bypasses the expiry limit but not a valid lease; when a normal refresh is in flight in the same process, force waits for it to end and then forces one more refresh (the in-flight normal refresh may reuse the URL and skip the CDN), and concurrent forces merge into this one.
- The first hop is requested every round; when `builtin_provider_config_json` is the same URL as the last successful download and less than an hour has passed, the CDN is skipped, recorded as unchanged. The "one hour" and the expiry judgment use the same 5-second tolerance, or a round arriving slightly early at a one-hour interval would be postponed another hour. A URL change, over an hour, or a manual force re-downloads. The control file additionally records `releaseUrl` and `releaseDownloadedAt`; when missing, it downloads on demand, without affecting the revision judgment. So publishing a new config must use a new URL (see step 3 of the operation order above), or it takes effect at most an hour later.
- Caches are isolated by platform, App version and control-plane Endpoint; changing the CDN URL does not reset the source version. Test/production cannot be judged content-identical by the same revision alone.
- The Managed Worker does not download independently; mobile uses the target Host. When Builtin and Account are unaligned, keep the last complete Registry; a mixed state must not be published.
- Personal intent is not overridden, and existing execution Models are not changed in place; never promise current requests or all existing runs switch immediately.
- A rollback publishes **the verified old behavior/corrected content at a higher revision**. Just pointing the URL back to a lower revision cannot roll back already-upgraded clients; if the client code is incompatible, a fixed client version or a verified delivery restriction is needed.

Implementation verification: [Release Source](../../packages/provider-node/src/zcode-builtin-provider-config-source.ts), [refresh coordination](../../packages/provider-node/src/zcode-builtin-remote-synchronizer.ts), [Registry version pairing](../../packages/provider/src/registry-service.ts). This round did not query the current online pointer; no historical online revision can substitute for today's production state.

### Refresh-Cadence Acceptance

| ID     | Precondition → action                           | Assertions                                                                  |
| ------ | ----------------------------------------------- | --------------------------------------------------------------------------- |
| BIR-01 | first-hop interval 60 seconds, URL unchanged → wait two rounds; then switch to a new URL | the first hop fires about every 60 seconds; a round with an unchanged URL does not request the CDN; the new URL takes effect automatically within one interval |
| BIR-02 | continuing BIR-01, URL unchanged → click 「刷新」 (Refresh) on the settings page | the CDN of the same URL is re-downloaded |

- E2E: `packages/desktop/test/e2e/settings/providers/manual-review/pending/provider-builtin-refresh-cadence.test.ts` (manual-review, not in CI). The case sends no model request, but with manual-review and no case-local fixture it defaults to capture, so replay must be explicit: `E2E_PROVIDER_HTTP_MODE=replay E2E_PROVIDER_REPLAY_FIXTURE_PATH=<repo>/packages/desktop/test/e2e/fixtures/upstream/common.json pnpm test:e2e -- --spec <the file above>`.
- Cadence details are covered by the CLI test `apps/spark-cli/packages/bootstrap/tests/process-provider-builtin-refresh-cadence.test.ts`: expiry tolerance, URL reuse and the one-hour fallback (including slightly-early rounds), force while a normal refresh is in flight, interval bounds, revocation and failure backoff, standalone CLI scheduling.
