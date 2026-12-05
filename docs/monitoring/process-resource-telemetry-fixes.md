# Process resource telemetry review fixes: impact and verification

## Feature Summary

2026-09-15, based on `3e6ac3d643`, fixing R1-R7, N1/N2. Mode is planning / implementation;
changed layers are validation, commit-effect; instantaneous memory grouping and dedup are not task persistence or recovery.
The behavior contract is in the [main spec](./process-resource-telemetry.md#复审修复契约2026-09-15).
Out of scope: UI hints, version-number hard gates, RPC framework refactor, task/queue/recovery protocol, live ARMS config.

## UI Surface Matrix

| Scenario / entry | Shared implementation and authoritative owner | Validation and side effects | Mode / isolation |
| --- | --- | --- | --- |
| Desktop connecting to a standalone Server | connectServerRemote → Host connection handle | server-info capability decides bypass subscription | still connects without the capability; workspace drafts or tasks unchanged |
| Desktop local and SSH/WSL/Docker | Host services → main telemetry exit | companion processes keep the subscription | the corresponding UI, runtime state or settings unchanged |
| Multi-window same-Server Bash | CLI single-command owner → main | completion-token validation, bounded dedup, ARMS projection | event count does not grow with connection count |
| Phone remote-control attachment | Agent connection scope | telemetry events stay empty | continuous/replayable recovery semantics unchanged |

## Shared And Divergent Behavior

UI, candidates, defaults and persistence are all unchanged. Shared Host forwarding and the main exit; the Server only subscribes
when the capability is explicitly supported, and local plus companion deployment paths keep their existing capabilities. Aggregated separately across environments, summed for multiple instances in the same environment; old producers missing new fields stay compatible.

## Feature Relationships / State Owners And Commit Sinks

| Rank | Chain / owner | Reason and basis |
| --- | --- | --- |
| must-inspect | shared server-info → two Server kinds → Host helper/index | the new capability's declaration, parsing and subscription gate must be consistent |
| must-inspect | CLI Bash owner → shared protocol → services/Host → main | the completionToken is generated before fan-out and deduplicated at the sole exit |
| must-inspect | Host environment identity → CLI/MCP source → window aggregator | the isolation key runs through; the whitelist projection does not leak identity |
| must-inspect | CLI source → external app totals | the arrival moment belongs to the original reading; delivery cannot extend validity |
| should-inspect | Host self heap / renderer heap | same-tick max and delivery-clearing rules consistent |
| invariant-only | terminal attachment / task realtime / CommandInbox | no new session subscription, queue, snapshot or replay state |
| evidence-only | telemetry tests / CI guard | contracts verified by trigger-scenario assertions; test passes are not extrapolated to real machines |

## Must-Preserve Invariants

- One runtime environment's CPU/RSS only sums within its own group; hardware specs are not identity.
- Sample expiry is based on actual receive time; timers produce no new reading facts.
- Completion tokens and environment identity are only used in bypass memory; the event property whitelist and 20-property limit are unchanged.
- main has no external sampling process; no new periodic timers, disk queues or persistence.
- Telemetry exceptions do not affect Bash completion, remote connections or desktop/phone task delivery.

## Codegraph Evidence

The current toolset has no codegraph; no codegraph impact scan was executed. Substituted by the pinned diff, direct caller search and architecture context,
about two layers deep: registerHostServiceResourceTelemetry's local/remote entries,
ingestCliResourceSample / ingestMcpResourceSamples' Host main dispatch,
ingestToolExecResource's protocol producers and whitelist exit. Not all statically reachable nodes are treated as product impact.

## Graph Drift Candidates / Graph Delta

The telemetry capability's doc list was missing the main process-resource spec; that entry and the environment-isolation / completion-token-not-leaving-the-network
invariants were added. The existing UI surface and task state owner are unchanged.

## Unresolved Questions / Clarification Log

No questions blocking this fix. The user has authorized item-by-item fixes; the existing "one event describes one runtime environment" contract is adopted,
and connections are kept when an old Server lacks the capability. UI hints or requiring old Server upgrades are not necessary fixes.

## Planning Handoff / Accepted Cases

| Case | Setup and action | Assertion | Evidence / status |
| --- | --- | --- | --- |
| PRT-031 | old/new server-info, establish Host telemetry subscription | no subscription and the server survives without the capability; four bypasses normal with the capability | schema / Host / localhost WS integration passed; old Core probe exit 0 |
| PRT-032 | the same completion token arrives repeatedly via different Hosts; same metrics with different tokens | the former reported once, the latter separately; the set is bounded and cleared on reset | protocol / CLI / main regressions passed; cap and reset verified |
| PRT-033 | chat/aux out of phase, aux stops updating, periodic and exit flush | new readings delivered by group; old readings exit the total after two cycles | controlled-clock regression passed, including same-group instance expiry and CLI/MCP budgets |
| PRT-034 | same-spec different environments and same-environment multi-instance, CLI and MCP | no cross-environment summing; same-environment totals; final properties have no identity | Host / source / window / exit regressions passed |
| PRT-035 | two Host heaps same tick high→low, low→high | max consistent, not resubmitted next tick | selfHeap / integration regressions passed |
| PRT-036 | actual source paths, forbidden calls and exemptions | all protected, legitimate on-demand sampling exemptions still effective | guard / repo hygiene passed, 73 files / 2 active exemptions |
| PRT-037 | backticks in regex, character classes, division, comments and templates | real calls hit, real comments ignored, no state drift across the repo | guard 31 regressions passed, including real stability source |

## Dimensions / Pruning / Matrix Backfill

High-risk combinations are Server capability × connection, instance × environment, reading phase × expiry, Bash completion × multi-Host.
Theme/language/screen size pruned for no UI changes; task stream/snapshot only verified for invariants because the bypass is attachment-isolated.
The main spec syncs the new fields' compatibility, privacy and mixed-installation acceptance; old test files gain trigger conditions per the cases above.
E2E enters through the existing resource-role cases, adding bypass dedup / environment grouping verification; no model-provider recording needed.

## Verification record

Pre-implementation freshness and post-implementation architecture:check --changed both pass, no new architecture violations.

- App-side targeted Vitest: 24 files / 268 items passed; then same-group expiry and source-budget regressions added, related 3 files / 39 items passed;
  shared event whitelist and doc contract another 10 items passed. Tests failed first, then implemented; old assertions were not changed into wrong behavior.
- CLI Bash telemetry and real lifecycle: 2 files / 16 items passed; protocol completion-token old/new input compatibility verified.
- pnpm typecheck, pnpm lint and desktop typecheck:e2e pass; root lint is 0 errors / 43 existing warnings.
- Gates and repo hygiene: 73 actually-tracked files, 0 violations, 2 active exemptions; graph YAML parsing, node ID uniqueness and
  this capability's doc/code seed existence checks pass. The codegraph tool is unavailable; its index scan is not claimed complete.
- The CLI package extra full check did not pass: 55 pinned-HEAD pre-existing interface/fixture/migration expectation mismatches, plus 1 suite importing
  a deleted module; 8 concurrency failures passed on serial re-verification, load root cause unconfirmed. The relevant code was checked verbatim against baseline; this round's UUID
  logic does not enter those failure paths. The package lint's 26 max-lines errors are all in unchanged files; this round's Bash-source targeted lint passes.
- The first Electron smoke failed at Host startup because parallel typecheck overwrote the out/host bundle; isolated utilityProcess
  reproduced ERR_MODULE_NOT_FOUND. After a full serial rebuild, PRT-023 passed: 1 spec / 1 case, exit code 0, verifying real
  main / renderer / Host and system events. The report is at
  `packages/desktop/.e2e-artifacts/desktop-e2e-20260915105255962-p18104-75dc094004a00c1b/summary.md`。

R3 backfilled an original-candidate omission during implementation: device totals now update by each instance's original arrival moment, avoiding a same-group other active instance keeping
exited processes alive. The external cache budget was adjusted from 64 to 128, keeping the original MCP space and accommodating 64 CLI instances, still with no new timers.
R2 adopted CLI random completion tokens + main sole-exit dedup, covering cross-window Hosts; the rejected
single-Host reference-counting scheme would still leave cross-window duplicates.

Rollback can revert this fix commit; rolling back only main would lose dedup/environment isolation, and old strict consumers would also drop new CLI fields,
so a same-version app-package rollback is needed. No persistence format or database migration. Real Windows/Linux, SSH/WSL/Docker and the full
old-Server Desktop E2E are still unverified; mocks or localhost module probes do not substitute for real-machine conclusions.

## PRT-031: E2E boundary of Desktop connecting to an old Server

The accepted real Desktop case: start a pinned old-version standalone Server on isolated localhost, initiate the connection from the existing preload
`window.zcode.connectRemote`, going through the formal capability gate of Main → Window Host → `host/index.ts`.
When the old server-info lacks the resource capability, this telemetry subscription group is not sent; the Server stays alive, the connection returns a sessionId successfully,
existing business RPCs work, and finally the formal disposeRemoteSession recycles. This case sends no model requests.

Current state: **waiting for a ready-made old-version Server fixture; no new pending spec added, and this Desktop remote E2E not executed**.
The repo's existing E2E has no directly reusable localhost old-version standalone Server fixture. After the resource gate, the formal connection must also
complete Provider Provisioning's initialSync and renderer attachment; a narrow stub exposing only the old telemetry event surface
is insufficient for these steps. A later provisioning failure cannot count as "connection successful" and cannot prove the complete Desktop path.
Temporarily copying the old Core/business services for this regression, or adding a production test backdoor, would exceed this case's necessary boundary, so neither was introduced.

Evidence already passing includes: `serverRemoteConnection.test.ts`'s real localhost WebSocket integration tests
(subscription skipped when the capability is missing, business RPCs keep working; forwarded normally when the capability is true), and a pinned-baseline old-Core
isolated WebSocket probe. The former verifies capability semantics through the real connector/RPC/helper, but the gate parameters are passed by the test
without executing the packaged Desktop's `host/index.ts`; the latter likewise contains no real Desktop. Neither replaces the E2E above.
The existing `process-resource-telemetry-roles.test.ts` can verify local real Electron resource reporting, and its coverage does not include
old standalone Server connections either.

The follow-up minimum precondition is a pinned-version, complete old Server asset that can start in an isolated test HOME/cwd and shut down correctly,
keeping that version's real server-info, RPC event surface and Provider Provisioning implementation. Then PRT-031 will be written into
`packages/desktop/test/e2e/manual-review/pending/`, reusing the existing Desktop initialization and formal connect/release interfaces,
with promotion decided after actual runs and human review.
