# MR 2028 change scope: Workspace Hook Trust v2 (feat/hook-trust-v2 → staging)

**Total**: 21 commits / 196 files / +25,700 −1,225 (based on origin/staging).

## 0. What this MR does

Workspace Hook Trust = a workspace-level Hook trust/admission mechanism (soft gate). Background attack chain: an external deep link
→ opens a malicious workspace → the SessionStart hook declared by the project config auto-executes local commands. The earlier fix stripped project
hooks out of executable config (always ignored); this MR builds the full trust system on top of that and restores project hook
availability:

- Project hook declarations are normalized into an immutable `HookBundleSnapshot`, computing a `hookDeclarationDigest` per entry;
- Persistent Trust is stored in the user-side trust store keyed by `workspaceIdentity + hookDeclarationDigest`
  (`~/.spark/security/workspace-hook-trust-v1.json`; workspace files cannot grant trust to themselves);
- **Soft gate**: untrusted hooks do not block the turn - they are skipped this round and reported as `HookRunBlocked`, a
  pending banner appears at the bottom of the chat, and the user clicks "trust" entry by entry in `设置 → 钩子` (the Hooks settings page); trust only affects future natural events, and already-skipped
  SessionStart is not re-run; declaration semantics change → digest changes → old Trust invalidated;
- managed policy deny wins; no capable host, corrupt store and snapshot mismatch all fail closed;
- headless/CLI operates through `forge hooks trust status|grant|revoke`.

Semantic authority spec: `docs/specs/workspace-hook-trust-persistent-only.md` (v2 keeps only "per-entry persistent Trust of a single precise
declaration" as the one authorization form, deleting v1's allow_once/trust_all/keep_blocked polymorphic authorization).

## 1. Layered change overview

```
┌─ UI ─────────────────────────────────────────────────────────────┐
│ Settings → Hooks inline [Trust] button + lock switch · pending banner · review store  │  27 files
├─ Services ───────────────────────────────────────────────────────┤
│ hooksService reads trust store (full schema same judgment) · settings data model   │  18 files
├─ Shared ─────────────────────────────────────────────────────────┤
│ v4 protocol projection workspaceHookAdmission/review · discovery · store     │  30 files
│ file schema (single source of truth, contracts re-export)                      │
├─ Bootstrap（apps/spark-cli）─────────────────────────────────────┤
│ app wiring · review controller/supervisor · pretrust RPC ·         │  46 files
│ CLI status/grant/revoke · v4 commands handlers                   │
├─ Core ───────────────────────────────────────────────────────────┤
│ trust domain (digest/records/evaluation) · coordinator · runtime        │  31 files
│ admission (soft gate + HookRunBlocked) · review flow · policy/telemetry│
├─ Contracts / Adapters / CLI ─────────────────────────────────────┤
│ trust store file/record/decision schema · atomic persistence (rename retry) │  26 files
│ · spark hooks trust commands                                         │
├─ Desktop E2E ────────────────────────────────────────────────────┤
│ HK05–HK07 manual-review pending spec + fixture + wdio cold-start wiring  │   3 files
├─ Docs / Scripts ─────────────────────────────────────────────────┤
│ main spec/persistent-only/soft-gate · user guide · manual acceptance ·         │  13 files
│ UAT fixture generator · coverage matrix · change-scope doc               │
└──────────────────────────────────────────────────────────────────┘
```

## 2. Per-module details

| Module | Size | Core content |
| --- | --- | --- |
| **bootstrap** | 46 files +6,879−337 | review flow's sole production entry `requestReview` (controller L607: flow reuse/supervisor/serial queue/deadline closeout); workspace-level Settings pretrust RPC (new in v2, no-session scenario, persisted after managed policy check); `forge hooks trust` CLI domain logic (status reports `workspace_hooks_trust_store_corrupt` explicitly on corrupt); v4 protocol commands wiring |
| **core** | 31 files +3,480−358 | the trust domain trio (types/domain/records); `evaluateWorkspaceHookEntry` (`effectiveRunnable = admitted && configuredEnabled && policy != deny`); per-workspace coordinator (security revision, policy subscription); runtime admission (pending report `{pendingCount,bundleDigest,workspaceIdentity}`); runner soft gate emits `HookRunBlocked` (reasonCode `workspace_hooks_pending_trust`, does not block the turn) |
| **shared** | 30 files +2,625−55 | v4 protocol: `forge-protocol-v4/workspace-hook-review` (decision/target/payload), snapshot/delta incremental field `workspaceHookAdmission` (additive, default null); discovery alignment; **store file schema single source** `workspace-hook-trust-store-file.ts` (where the CR-01 fix landed) |
| **ui** | 27 files +2,524−103 | `HooksSection`/`HooksList` inline trust interaction (untrusted rows: [Trust] button + locked-off Switch, no status badge/no batch actions); `useWorkspaceHookInlineTrust` (the RPC must route to the target workspace's host, preventing cross-boundary); `WorkspaceHookPendingBanner` ([Review]/[Ignore], ignore is a renderer-local dismiss); review store; reasonCode→i18n mapping |
| **services** | 18 files +1,575−240 | `hooksService` reads workspace config + trust store (v2 final state: full strict schema, judged the same as runtime/adapters; async ENOENT distinguished); workspace hook settings model (discovery → UI rows); trust store corrupt reported as `trustStoreCorrupt` |
| **adapters** | 11 files +1,432−83 | file trust store: atomic write (temp+fsync+rename, bounded retries on Windows EPERM/EBUSY), file lock + stale cleanup, corrupt rename recovery (`*.corrupt-<ts>`), revoke empty-array rejection, compact |
| **contracts** | 6 files +724−2 | digest schema v1, review timeout, `WorkspaceHookTrustState`/admission class/reasonCode enums, effective state schema, bundle snapshot schema, review flow state, store file schema (now a shared re-export), policy schema |
| **cli** | 9 files +610−20 | `forge hooks trust status|review|grant|revoke` commands (--workspace/--hook-digest/--all-current/--bundle-digest/--json); human output includes grant guidance for pending and recovery guidance for corrupt |
| **desktop** | 5 files | HK05–HK07 formal e2e + fixture helper + wdio.conf cold-start wiring + case-local provider fixture/manifest |
| **docs** | 13 files +5,005−27 | main spec `workspace-hook-trust.md`, semantic authority `workspace-hook-trust-persistent-only.md`, soft-gate design `workspace-hook-trust-soft-gate.md`, user guide (including corrupt recovery), manual acceptance handbook, conversation-session case catalog (HK05-07) + coverage matrix, change-scope doc (this file) |
| **scripts** | 1 file +258 | `create-workspace-hook-trust-uat-fixture.mjs`: generates a harmless UAT workspace (3 declarations + executions.jsonl recorder), `--verify` on-site drift prevention |
| **root/other** | 2 files +137 | `pnpm-lock.yaml` (contracts adds the `@spark/shared` workspace dependency); `.agents/skills/feature-boundary-planner/references/forge-feature-graph.yaml` (feature graph registration) |

## 3. Key design decisions

1. **v2 = persistent-only** (`141ebf7bda`): deleted v1's polymorphic authorization state machine (allow_once/trust_all/
   keep_blocked/timeout auto-decision/SessionStart re-run/standalone review panel), keeping only per-entry precise persistent
   Trust. The decision contract converges to `{ action: "trust_selected"; reviewItemIds }`.
2. **trust store schema single source** (CR-01): the schema moved down to `@spark/shared` (zod4), contracts
   re-exports (the zod3 side does not compose references), and services/runtime/CLI judge the same file the same way - JSON syntax errors
   and structural illegality (missing schemaVersion/required fields, illegal decision/timestamps, unknown fields) are all corrupt
   fail-closed, and no trusted_persistent is shown while corrupt.
3. **Soft-gate semantics**: an untrusted hook is skipped this round + `HookRunBlocked` (not disguised as `HookRunFailed`),
   the turn does not wait; trust only affects future natural events; banner ignore is renderer-local behavior (key =
   sessionId+bundleDigest) and produces no Trust mutation.
4. **workspaceIdentity isolation throughout**: trust key, review binding, pretrust RPC and cache dedup all follow
   `workspaceIdentity` (local fallback workspacePath), and a remote workspace must not become a local submission channel through the path
   fallback.

## 4. Test and verification status

| Layer | Evidence |
| --- | --- |
| Unit/integration | 2,800+ cases: full coverage of contracts/core/adapters/bootstrap/cli/services/shared/ui (including CR-01 parity 9 cases red → green, 12 corrupt schema sample cases, review controller timing/concurrency/superseded) |
| Desktop E2E | HK05–HK07 manual-review pending spec, macOS replay 3/3 passed (`desktop-e2e-20260817093717062-p95687-5fe4ae6a35334d65`, rerun after the staging merge) |
| typecheck/lint | shared/services/contracts/bootstrap/cli + desktop all pass |
| Manual acceptance | `docs/testing/workspace-hook-trust-manual-acceptance.md` (UAT-01~05) + UAT fixture script |

**Verification still to add** (follow up after merge):

- Windows: trust store rename retry, e2e Docker admit / CI sharding (`run-windows-e2e-shards.mjs`).
- After manual review of the e2e spec, promote it to the formal directory via `e2e:promote` and update the matrix path.
- 6 pre-existing unit test failures upstream on staging (appARMSBootstrap minified pattern / feedback base assertion /
  onRuntimeLifecycle mock) are unrelated to this MR and need separate fixes.

## 4.5 Accompanying v4 concurrency fix (review note)

The MR contains one v4 change that is not in the hook trust domain but is logically coupled, declared explicitly here for informed review:

**turn-start uncertainty semantics in prompt-turn.ts / queue.ts** (+133/−81 and +31):

- Added the `turnStartUncertain` flag and the `fault.command.turnStartProjectionCommitFailed` reasonCode; `queue.ts`'s sendQueuedNow, when promotion fails with an uncertainty failure, **keeps promoting without rolling back to queued** - a late canonical TurnStarted concurrent with a retry would form duplicate messages.
- Logical link to the soft gate: the soft gate requires "a turn never waits for review", and the pending-hook skip path shares the same authority/projection commit timing with turn start; the concurrency window exposed after fixing admission exceptions injected into that timing belongs to the same commit chain and cannot be cleanly peeled off (peeling would require rewriting history and rebasing all later commits).
- Reviewers are advised to treat it as an independent concurrency-correctness fix: focus on queue.ts's `isPromptTurnStartUncertainFailure` branch (keeping promoting) and prompt-turn.ts's `isTurnStartAuthorityObserved` judgment.

**fork-edit-retry.ts**: the prettier reformat noise once mixed in (+24/−57, zero semantic change) has been reverted to the staging version and no longer appears in the MR diff.

## 5. Compatibility notes

- All protocol increments are additive (new v4 snapshot/delta fields default null), and old clients can ignore them.
- Users with existing forge.json/.spark/config.json will see project hooks change from "ignored by security policy" to
  "pending-trust soft gate" after upgrading, and will see the per-entry trust entry on the settings page the first time - the behavior change is expected and guided by the banner.
- Desktop continuous and phone replayable paths: trust judgment happens in the shared runtime/services layer,
  and stream/snapshot/queue/owner semantics are unchanged; the phone side uses the same review RPC and the same trust store.
