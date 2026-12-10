# Todo127 implementation, verification, and re-review

## Implementation boundary

2026-09-11 Goal authorized the implementation. It reuses the existing layering and Release schema, adds no data migration, restores no deleted fields, and modifies no other client/configs consumers.

```text
App / Server Environment       Standalone Prompt / TUI
既有 ApiClient                 既有 fetch
             \                /
       provider-node 共用 URL 下载
       控制面 → HTTPS CDN → 校验 → Active
                         │
                   Config 变化
                         │
             AccountProviderService
       Built-in / 凭据共用串行、过期结果丢弃
                         │
                同版本 Registry 发布

Environment 每分钟检查
  ├─ 下载：既有 lease + TTL + 失败退避
  └─ 仅未对齐时重建 Account（不受下载结果阻挡）
Managed Worker：只消费文件和 Host Account，不拥有下载循环
```

- Two phases share a 20-second total budget including the body; real byte cap 10,000,000; HTTPS CDN, URL userinfo forbidden, no redirect following, no account headers/Cookies. Failures only report the phase and schema path/error category, never the URL query, body, or Key.
- Success interval one hour; failures back off 1/2/4 minutes up to one hour; 30-second lease; an explicit refresh bypasses the TTL but not the lease. Normal checks log debug, updates info; cancellation does not count as a network failure.
- CLI Entry only materializes in-package resources and passes paths; the new bundled environment path is only for long-lived Standalone. Managed never creates a downloader even if it inherits that environment field.
- The Account source is built from the current Config; credentials and Built-in share one refresh queue; stale async results are not published. First concurrent reads merge, so the second reader is not mistaken for a new fact causing another startup failure after fail-closed.
- An Account rebuild failure keeps the complete old Registry; the one-minute check only rebuilds when versions are misaligned, never re-login, request a Key, or force a CDN re-download.
- Registry version guardrails, pinned execution, and the original Personal/Selection are kept. Fixed the late Active write at exit; file-lock close-out still completes asynchronously.

## Verification mapping

| Item           | Evidence                                                                                                                                                               |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| BR117-01/02/03 | `forge-builtin-download.test.ts`: new URL, missing fields, HTTP/JSON/schema/regex/CEL, both sides of 10 MB, 20-second two-phase total, cancel; Services tests assemble with the real NodeApiClient, no auth spread |
| BR117-03       | `forge-builtin-http.test.ts`: real HTTP returns headers but never ends the body, socket cancelled at about 20 seconds, next request succeeds; CDN test transport is mapped to localhost, not a real CDN TLS measurement |
| BR117-04/05    | Release 16 items + lifecycle 2 items: lease/force/version/Endpoint/exit, minute scheduling, 1-hour TTL, 1/2/4/8/16/32/60-minute backoff; old owner preserved without overwriting the control-file mechanism |
| BR117-06       | Bootstrap 12 items: new long-lived two-phase download→Active→Registry; unchanged credentials/no account still follow through, Managed does not download; existing real credential change, invalidation, and first-read failure keep passing |
| BR117-06/07    | AccountService 9 items, stale Built-in queries not published; `providerBuiltinRecovery.test.ts` uses real Config/Account/Registry, failure keeps the old version, and the next minute within TTL only recovers Account |
| BR117-08       | `forge-builtin-consumption.test.ts`: new Registry model update, previously fetched config unchanged, Personal byte-for-byte unchanged, personal overrides and selection kept; full-batch execution verification of truly created Core Models still awaits the final batch |
| BR117-09       | `forge-builtin-process.test.ts`: two real child processes observe atomic file replacement, all outputs show Built-in and Account at the same version; Linux and Pro macOS both pass, Windows untested |
| BR117-10       | Pro full Electron BR117-N02 passed: settings refresh→real HTTPS download→Registry→new Model wire; phone shared-host/SSH joint acceptance still untested, continuous/replayable protocol untouched |
| BR117-11       | Todo113's final revision22 file after round two passed 14 items, SHA256 in the full-batch final re-review; the earlier revision21 copy is historical evidence and does not mean it is published live |

Root typecheck, CLI Bootstrap/CLI typecheck, root lint (0 errors, 42 pre-existing warnings), and architecture (0 new/0 total violations) passed. The first batch run: 479 passed / 2 failed. One was Todo128's new local parameter mistakenly using the retired name `providerRevision`, changed to the true-semantics `registryRevision` (no behavior change); the other was a test deleting a temp directory while a background lease write had not closed out, changed to wait for the refresh to finish. The two corresponding files then passed 55 items. No boundary tests were relaxed and no sleep fallbacks added.

Re-review logs: `/tmp/provider127-{all-unit,review-fixes,standalone3,entry,integration,recovery,consumption,api-client,artifact,types2,cli-types,lint,arch}.log`. The real HTTP+process tests passed 2 items; CLI Entry passed 4 items. The integrity copy `/tmp/provider127-release-FPDKMA/forge-builtin-21.json` has SHA256 `e9403074ad99eca33538d8c76cc6cce9bffeca8daa84f767c44a2c51151cad08`.

## Pro supplementary acceptance (2026-09-12)

- `forge-builtin-http/process/consumption.test.ts` passed 3 items across 3 files on Pro Node24.14.0/Darwin arm64. A real slow body was cancelled at the 20-second budget, then retried; two real processes each published same-version Built-in/Account; Personal bytes and overrides and previously fetched config objects were kept. Log: `/tmp/provider-20260912-pro-builtin-runtime.log`. Keeping config objects is not passed off as freeze proof for created Core Models; the latter is still covered by the full-batch SDK/Core cases.
- Added accepted pending BR117-N02: the real Electron app obtains a versioned CDN URL from an isolated test HTTPS control plane; only the new URL returned by the control plane changed, clicking Settings refresh took capacity 500K→700K. The real connection test requests before/after refresh had `top_p` 0.17/0.37 with the same model identity; Personal byte-for-byte unchanged, and the preset recent-selection cache unchanged. No mocking of the downloader, Registry, platform, or Model; no Active writes, no everyday account reads, no real CDN publish.
- Case: `packages/desktop/test/e2e/settings/providers/provider-builtin-refresh.test.ts`. Local model responses are synthetic / fast-text, the manifest explicitly lists two requests, and no no-model-request claim is made; the control plane and CDN are served by the existing MITM test proxy using the configured CA, without relaxing product HTTPS validation.
- Settings page refresh does not become a pre-send business wait; this case still follows the established Host update notification/Account alignment path. It does not cover the running Model and does not replace paid-account entitlement or phone/SSH acceptance.
- Both the first round and the second round with supplementary persisted-selection assertions passed; the second round's evidence was mistakenly written into a test workspace that afterSession cleans up, so the existing report directory now keeps the network and wire data instead, with no product change. Final results are in the full-batch final re-review.

## Pre-release prerequisites and unfinished parts

The control plane and CDN actually return HTTP 200, but the new shared downloader rejects live revision19: two template accesses still contain `teamApiKeyManagementUrl`. That is an old published artifact with a field this round explicitly deleted; compatibility is not restored. Local/LKG is kept; publishing the new versioned URL is done by someone with permission, with no automatic upload or live pointer change.

Before actual release, run: `SPARK_BUILTIN_RELEASE_TEST_FILE=/absolute/path/final-file.json pnpm exec vitest run packages/provider-node/test/forge-builtin-integrity.test.ts`, record the file hash, and compare the downloaded hash after upload. A pass on the current copy cannot replace acceptance of the final file after later Todo113 changes, and a decoder pass cannot replace the integrity assertion.

This item's code, the desktop refresh end-to-end chain, and the final file check are done; phone/SSH, Windows, and real go-live verification limits remain in the Goal. They are not handed to 102 to hide, and full go-live acceptance is not declared complete.
