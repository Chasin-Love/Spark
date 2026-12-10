# Rebuilding the draft prewarm session after a runtime generation change

- Date: 2026-08-20
- Branch: `fix/draft-prewarm-runtime-rebuild` (based on `feat/cua-merge-0819`)
- Status: design confirmed, pending implementation

## Background

The user reported two symptoms; root cause diagnosis confirmed they are the two ends of the same chain:

1. **Images cannot be uploaded** (dev): after an attachment is added to the input box it sits still and can only be removed; there is no `attachmentBeginV4` in the logs.
2. **Cannot send after the upload finishes and computer control turns green** (production): after the image uploads successfully, clicking send fails.

### Root cause

CUA Helper readiness triggers an unconditional recycle of the agent runtime (the design comment at `packages/services/src/node.ts:1094-1102` says this is to recycle stranded agents that got `BROKER_UNAVAILABLE`). The recycle also flushes away the just-created, not yet persisted session in generation 1:

```
10:42:46.139  attachmentCommitV4 OK                     图片上传完成（gen1）
10:42:46.340  cua helper ready pid=33314                「电脑控制变绿」
10:42:46.991  agent process exited pid=33308            回收 stranded agent
10:42:49.531  agent process started runtimeGeneration=2 新 runtime
10:42:50.091  attachmentBeginV4 FAIL  sessionNotFound: sess_e0b036a8
10:42:50.129  subscribeConversationV4 FAIL  sessionNotFound: sess_e0b036a8
```

In the draft state `effectiveSessionId = sessionId ?? prewarmSessionId` (`SessionPane.tsx:1487`), and when `sessionId === null` it depends entirely on the prewarm session. After the prewarm session vanishes:

- `SessionPane.tsx:1637` calls `prewarmBinding.discard()` when the subscription errors;
- `discard()` sets `blockedInvalidationVersion = current.invalidationVersion` (`useDraftSessionPrewarm.ts:354`);
- `reconcile()` returns directly when `blockedInvalidationVersion === requestedVersion` (`:313-315`), and **does not rebuild for the same version**;
- so `prewarmSessionId` stays null forever and the attachment is stuck at `waitingSession`, which is symptom 1.

On a cold start, `createSession` fails with `ZCode Protocol client disposed` (`useDraftSessionPrewarm.ts:139-144` only warns, with no retry), reaching the same final state.

## Option choice

Confirmed in discussion: **tolerate the recycle and compensate afterwards**, rather than avoiding the recycle on the services side.

Reason: the services layer's recycle semantics are not changed (this branch introduced them on purpose to fix "CUA tools can never load"), and the risk is concentrated in the renderer; the cost is that the user will see a brief re-upload.

Rejected/deferred alternatives:
- On the recycle side, distinguish the trigger source (`onHelperHealthy` first cold-start readiness vs `onHelperCredentialsRotated`), so a workspace being served is not recycled;
- Add an active turn query to `ZCodeAgentService`, and really wire up `hasActiveTurnRef` (currently `() => false` at `node.ts:1467`).

These two do not conflict with this plan and can be pushed forward separately later.

**There is more than one recycle trigger source**, which is the key basis for choosing "compensate afterwards" over "block on the recycle side". Besides the first ready on cold start, the recovery path of the liveness watchdog also recycles. The dev log at 2026-08-20 12:26:

```
12:26:43.617  cua helper liveness: Helper unreachable (attempt 3); triggering resolver recovery
12:26:44.980  cua helper ready pid=97629
12:26:45.489  Spark agent cleanup ... reason='workspace-dispose'
              runtimeIdentity: /Users/dev/.spark/workspace/default:4:57273
```

The recycle fires 509ms after helper ready, and that workspace had already reached generation 4. Blocking from the recycle side would need to cover the three paths `onHelperHealthy`, `onHelperCredentialsRotated` and liveness recovery, a change surface clearly larger than renderer-side compensation.

## Goals

- After a runtime generation change, the draft state can automatically get a prewarm session valid in the new runtime.
- Sending is forbidden during the generation change; it is lifted after a successful rebuild or a timeout.
- Attachments are re-uploaded to the new session automatically after the generation change, with no manual redo by the user.

## Non-goals

- Do not change the services-side recycle semantics, and do not touch `hasActiveTurn`.
- Do not handle recovery of the formal session state (`sessionId !== null`); that path is handled by the CLI's `cold-session-resume.ts`.
- Do not change the external interface of `useDraftSessionPrewarm`.

## Design

### 1. Trigger and rebuild chain

Reuse the existing path, and create no new subscription:

```
transport.onRuntimeRestart                         SessionPane props:446，已按 workspaceKey 过滤
  → 新增 effect（仅 sessionId === null）
  → invalidateDraftRuntime(workspacePath, workspaceIdentity)    已存在：sparkSessionStoreWorkspaceSlice.ts:408
  → draftRuntimeInvalidationVersion + 1
  → reconcile()：清 blockedInvalidationVersion → retireCurrent → startCurrent
  → onReady → 新 binding → prewarmSessionId → effectiveSessionId
```

The only new code in **this section** is that effect in SessionPane (the gate and attachment changes are in sections 2, 3 and 4). Rebuild, gate clearing, single flight and old session cleanup are all existing logic in the coordinator:

- `reconcile()` clears `blockedInvalidationVersion` when `requestedVersion` changes (`useDraftSessionPrewarm.ts:297-302`), lifting the permanent gate set by `discard()`;
- `retireCurrent()` → `controller.dispose()`, and `dispose()` calls `deleteSession` only when `promotionState === "draft"` (`:169`). **A generation change during a send in progress (`pending`) does not delete the running session by mistake**; this protection already exists.

**The formal session state does not trigger**: when `sessionId !== null`, `invalidateDraftRuntime` is not called.

### 2. Send gate

Maintain a `draftRebuilding` state inside SessionPane, without changing the hook interface (`binding === null` cannot distinguish "rebuilding" from "permanent fallback", but SessionPane knows whether the invalidate was triggered by itself).

- Set to `true` on invalidate;
- Set to `false` when a new `prewarmBinding` arrives;
- Set to `false` after a **5s timeout**, falling back to the existing "create a formal session on send" path (the `beginPromotion` branch at `SessionPane.tsx:1829` / `:1886`);
- Another generation change while rebuilding → reset the timer;
- Wire into the `disabled` computation at `SessionPane.tsx:3494`;
- Add a hint line, so the button is not silently grayed out.

Basis for the timeout: the measured agent `start → ready` is about 550-650ms and `createSession` takes a few hundred ms more, so 5s leaves ample margin without making the user wait long.

**Permanent disabling is not allowed**: a rebuild failure must fall back, otherwise the user cannot send any message while the runtime stays abnormal.

A timeout and a successful rebuild are not mutually exclusive: after the timeout lifts the disabling, a late `prewarmBinding` still arrives normally and updates `effectiveSessionId`, and the attachments are woken up to re-upload. The timeout only lifts the gate and does not cancel the rebuild.

### 3. Race in attachment re-upload

On a generation change two chains touch attachments at the same time:

- The `onRuntimeRestart` callback at `useComposerAttachments.ts:461`: clears the ref, `autoRetryCount + 1`, and enqueues by `target.sessionId`;
- The effect at `:441`: when `attachmentSessionId` becomes truthy it re-enqueues `waitingSession`.

The problem is that `:461` reads `targetsRef.current`, which is an **old value written during render** (`:192-199`). When the generation change event arrives it still holds the invalidated sessionId, so it enqueues with the old id; this is exactly the cause of that `sessionNotFound` in the log.

Decouple the two chains:

- `:461` no longer decides enqueueing by `target.sessionId`, and **always sets `waitingSession`** (after a generation change the old id is certainly invalid), leaving `:441` to wake them uniformly;
- Add `restartEpoch` (hook-internal state, incremented in the `onRuntimeRestart` callback), and add it to the dependencies of the `:441` effect, so that after a generation change it forces a rescan of `waitingSession` and enqueues.

`restartEpoch` is required: after a runtime restart in the formal session state `attachmentSessionId` does not change, an effect depending only on it will not rerun, and attachments would stay at `waitingSession` forever.

Two kinds of attachments are unaffected (already skipped at `:470-476`):
- `localZeroCopy` (a local file dragged in, whose `ref` is directly the local path and is never uploaded): this explains why the problem concentrates on pasted/screenshot images, which have no `localPath`;
- `referenceOwnership === "session"` (already sent with the message).

### 4. Re-upload quota

`:481` currently judges `failed` once `autoRetryCount >= 1`. A re-upload after a generation change is not "retrying a failed upload" but "uploading again to a changed session", and using the same counter would let generation changes burn the user-visible upload retry quota.

**Change to two separately counted counters:**

- `autoRetryCount` keeps its original semantics (automatic retry of a failed upload itself), with the cap kept at 1, untouched;
- Add `runtimeRebuildRetryCount`, incremented only when a generation change triggers a re-upload in the draft state, with a cap of 5.

The reason for not merging the counters is that generation changes are more frequent than first estimated: in the 2026-08-20 12:26 dev log the same workspace had reached `runtimeGeneration=4` (3 generation changes), and there is more than one recycle trigger source (see "Option choice" (方案选择)), so a single counter with a cap of 3 would be exhausted in normal use and falsely report failure.

Deduplicate with `restartEpoch`, ensuring **the same generation change triggers only one re-upload**; the cap of 5 serves only as a fallback when the helper crashes repeatedly.

### 5. Tests

| Layer | Case |
| --- | --- |
| coordinator | when `invalidationVersion` increments, retire + rebuild; `blockedInvalidationVersion` is cleared |
| controller | `dispose()` does not delete the session in the `pending` state (regression protection) |
| attachments | set `waitingSession` after a generation change; enqueue after the new sessionId arrives; can also be woken by `restartEpoch` when the formal-state sessionId does not change |
| attachments | no repeated re-upload within the same `restartEpoch`; `runtimeRebuildRetryCount` reaching 5 is judged `failed`, and does not affect `autoRetryCount` |
| gate | disabled while rebuilding; lifted when a new binding arrives; lifted on timeout and falls back |

Two known local pitfalls:

- If the timeout timer is `unref`'d, the defect is masked by the vitest runner (the runner itself keeps the event loop alive); a tsx child process probe is needed to verify, and unit tests alone are not enough.
- The desktop-side `test/*.test.ts` belongs to no tsconfig, so the root `pnpm typecheck` cannot cover it; when a change touches desktop it must be verified separately.

## Boundaries and failure modes

| Situation | Behavior |
| --- | --- |
| Another generation change during the rebuild | `invalidationVersion` +1 again, reconcile retires + builds again; the gate timer resets |
| Generation change during a send in progress | `promotionState === "pending"`, `dispose()` does not delete the session; the formal session is handled by cold-resume |
| Switching workspace | `invalidateDraftRuntime` is targeted by `workspacePath` / `workspaceIdentity`, and does not affect other workspaces |
| Rebuild failure / timeout | lift the disabling and fall back to the no-prewarm send path; attachments stay `waitingSession` until a valid session exists next time |
| Old session cleanup failure | harmless: the old session is already gone with the runtime, and the catch of `deleteCreatedSession` already ignores the failure |

## Risks

- **Re-upload visibility**: the user will see the attachment progress bar return to 0 and upload once more. This is expected behavior, and the copy (`chat.attachments.upload.runtimeRestarted`) must read like it is not an error.
- **Gate false positives**: if `onRuntimeRestart` fires wrongly in a non-draft state, it would disable sending for 5s for nothing. The effect tightens this with `sessionId === null`, and tests cover it.
- **This plan does not remove the recycle itself**: CUA Helper cold start still recycles the agent, and the user still goes through one session generation change. Removing it fully needs one of the two deferred alternatives above.
