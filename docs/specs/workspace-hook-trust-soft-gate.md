# Workspace Hook Trust Soft Gate Design

> Status: implemented. The 2026-08-13 persistent-trust simplification is defined by
> [`workspace-hook-trust-persistent-only.md`](./workspace-hook-trust-persistent-only.md);
> the old descriptions in this document involving `allow_once`, `keep_blocked`, the standalone review panel and the SessionStart re-run are all superseded by that spec.

## 1. First principles

Start from basic security and product axioms, not from the existing implementation:

1. **Untrusted code never runs.** default-deny is the floor, and no interaction design may loosen it.
2. **The conversation must not be hijacked by a security decision.** A blocked user will click "trust all" to unblock the conversation: coerced consent is not consent (the consent fatigue anti-pattern). Trust decisions must be made out of band, in a no-pressure setting.
3. **If a policy changes behavior, it must be visible.** When a hook is skipped, the user must be able to see in the chat itself "why it did not take effect" and "where to handle it".
4. **Trust is an asynchronous act that acts on the future and does not retroactively unlock the past.** There is no semantics of "the turn stops and waits for the review result before continuing".
5. **Keep execution-point complexity in the admission layer.** Do not spread the security state machine into remote layers such as protocol RPC, queues and UI navigation.

From axioms 2+4: **a turn never stops to wait for review**; from axiom 1: **a pending hook is skipped (blocked) directly this turn**; from axiom 3: **a composer icon reminder + one click to review**; from axiom 5: **delete the whole parked-turn protocol machinery**.

## 2. Behavior comparison

```
旧(硬门禁):
  user prompt ──ACK──> turn 停在 activate() ──强制打开 Settings/Hooks──> 用户被迫决策
                        │                                                    │
                        └──── 10min watchdog / turnStartTimeout（超时不写 Trust） ────┘
                        (审核完成后 turn 才继续;用户被丢在设置页)

新(软门禁):
  user prompt ──ACK──> turn 立即执行,pending hooks 一律跳过(HookRunBlocked)
                        │
                        └─> 事件: WorkspaceHookAdmissionUpdated { pendingCount>0 }
                              └─> snapshot.workspaceHookAdmission
                                    └─> composer 权限右侧 Hook 图标 + 未读点 → 点击浮层 [N 个 Hook 待审核] [去审核] [忽略]
                                          └─(用户主动点击)─> requestWorkspaceHookReview
                                                └─> controller 开 review flow(受 supervisor 监管)
                                                      └─> Settings/Hooks 未信任行显示[信任]
                                                            └─> exact persistent trust 落盘,revision bump
                                                                  └─> 只影响未来自然发生的 Hook event
```

Sequence (the trust-taking-effect chain involves state sync, so it is drawn per the convention):

```
Renderer                     V4 Server(bootstrap)                Core Runtime
   │                              │                                   │
   │ prompt #1                    │                                   │
   ├─────────────────────────────>│ startPromptTurn                   │
   │                              ├──────────────────────────────────>│ activate(): pending → skip
   │                              │        WorkspaceHookAdmission     │ 记录 skippedSessionStart
   │<── snapshot{pendingCount:2} ─┤<──────── Updated(2) ──────────────┤ + securityRevision R1
   │ [Hook 图标出现]               │                                   │ turn 正常执行(无 hooks)
   │                              │                                   │
   │ 点击[去审核]                  │                                   │
   ├─ requestWorkspaceHookReview >│ openReviewFlow + supervise        │
   │<── ReviewRequested ──────────┤                                   │
   │ 行内点击[信任]                 │                                   │
   ├─ respondWorkspaceHookReview >│ exact grant → 落盘 → revision R2  │
   │<── ReviewSettled ────────────┤                                   │
   │<── snapshot{pendingCount:0} ─┤<──── AdmissionUpdated(0) ─────────┤
   │ [Hook 图标消失]               │                                   │
   │ prompt #2                    │                                   │
   ├─────────────────────────────>│ startPromptTurn                   │
   │                              ├──────────────────────────────────>│ 不补跑旧 SessionStart
   │                              │                                   │ 仅后续自然事件使用新 Trust
```

## 3. Design decisions

### D1. Admission layer: pending means skip, no longer open a flow or wait (core)

`workspace-hook-runtime-admission.ts`:

- Delete `reviewPendingSnapshot()` and its call in `activate()`, the `reviewActivation` state, and the waiting use of the `review` port.
- The runtime semantics of a pending declaration are **exactly the same** as the existing headless path: the runner emits `HookRunBlocked` per item (`errorCode: workspace_hooks_pending_trust`), and the turn executes as usual. Desktop and headless semantics merge, with no more fork.
- After `activate()` computes the pending snapshot, it reports `{ pendingCount, bundleDigest, workspaceIdentity }` through a new port (see D2).
- `waitForWorkspaceHookAdmission` is kept (trust-store bootstrap still needs it), and only the review-waiting call site is deleted.
- The semantics of the fail-closed path (`bootstrapFailed` / `invalidatedReason`) are unchanged.

### D2. Session-level state carrier: snapshot additive field (shared + bootstrap)

- `conversationSnapshotSchema` gets a new additive field (**must carry `default: null`**, following the snapshot.ts freeze rule):

  ```ts
  workspaceHookAdmission: {
    pendingCount: number;      // number of declarations with configuredEnabled && admissionClass === "pending"
    bundleDigest: string;      // idempotent key for icon read / ignore
    workspaceIdentity?: string;
  } | null
  ```

- New session event `WorkspaceHookAdmissionUpdated` (same family as `WorkspaceHookReviewRequested/Settled/Superseded`); the projection layer writes/clears the snapshot field from it (`pendingCount === 0` → set null).
- Trigger points:
  1. after `activate()` (startup / resume) finishes the evaluation;
  2. after exact persistent trust, the controller re-evaluates and publishes;
  3. likewise after a toggle rebuilds the bundle and after revoke.
- **Do not use** `pendingInteractions` to carry admission (it has the load-bearing "blocking" semantics: hide the composer, press the spinner, notify, sidebar); `hooksService.loadHooks` is used only for the static persistent Trust view in Settings. The snapshot goes through the V4 protocol, so desktop/Web remote control share the same source naturally, meeting the multi-client constraint.

### D3. Open the review flow on demand: new command `requestWorkspaceHookReview` (shared + bootstrap)

- The command shape clones the non-flow target variant of `revokeWorkspaceHookTrust` (`sessionId + workspaceIdentity + bundleDigest`, no interactionId).
- Handler → the controller's existing `openReviewFlowForNewPendingItems(getCurrentSnapshot())`; when an active flow exists it is reused (`openOrReuseFlow` is idempotent).
- **Must go through `superviseFlow`**, otherwise we repeat the UAT bug "the panel is permanently dead after revoke" (see the header comment of `workspace-hook-review-supervisor.ts`).
- A flow deadline only expires the immutable request and sends `ReviewSettled(timed_out)`; it does not create Trust,
  does not write a negative decision, and does not clear the admission pending. The user can request a new generation again from the icon popover.

### D4. UI: composer Hook icon reminder + click popover (2026-10-26)

- `WorkspaceHookPendingIndicator` sits immediately to the right of the `ConversationComposer` permission selector and to the left of the CUA entry; the persistent banner above the composer is removed.
- The only business data source is still `snapshot.workspaceHookAdmission`. The icon shows only for a real session with `pendingCount > 0` where the current `sessionId + bundleDigest` is not ignored; it does not show for drafts, no pending, or read-only sessions.
- The icon reuses the `Anchor` of the Hooks settings page, using the standard 28px composer icon button. A Sky-colored dot at the top right marks unread, reusing the `workspace-admission-unread` token (light sky-500, dark sky-400), and does not change with the black/white brand colors; the button uses a localized name and pending description, and the reminder must not rely on color alone.
- Click, Enter/Space or touch opens a lightweight Popover above the icon (a clickable tooltip in product terms). The popover contains the original copy, the original "去审核" (Go review) and "忽略" (Ignore) buttons; hover does not expand it automatically. Esc, an outside click or clicking the icon again closes it, and it can be reopened after closing.
- The first expansion marks the current `sessionId + bundleDigest` as read, the dot disappears, and the icon stays. Read/ignore share the renderer in-memory state, which is kept when switching sessions and coming back, and reset on refresh; a bundle change makes it unread again. Business admission and Trust are not affected by read state.
- The popover expanded state belongs only to the current component; it closes when the session or bundle changes, so an old popover never auto-shows new content. When the snapshot pending count returns to zero, the icon and popover are removed together.
- [去审核] (Go review) closes the popover and continues with `setPendingSettingsSectionIntent("hooks")` + `openSettingsTab()` + `requestWorkspaceHookReview` through the existing command binding; on command failure the existing warn logging continues, with no retry or timed sync added.
- [忽略] (Ignore) closes the popover and hides the icon for the current key, without writing Trust; a later new bundle / new session reminds again.
- The Popover uses existing theme tokens and shared components; on narrow screens it is kept inside the viewport, the text wraps, and both actions stay reachable. It supports Chinese and English, Zai Light/Dark, and desktop and mobile Web share the composer.
- `workspaceHookReview` still does not block the composer and does not auto-jump to settings. Settings still only does per-item persistent trust; no new review action is added and Hook execution rules do not change.

```text
Runtime admission → V4 snapshot → Composer Hook 图标
                      │                 │ 点击
                      │                 v
                      │       renderer 已读 + 打开浮层
                      │          ├─ 去审核 → 既有 review 命令 → Hooks 设置
                      │          └─ 忽略 → renderer 隐藏当前 session+bundle
                      └─ pending=0 → 图标与浮层移除

desktop continuous / mobile replayable → 同一 snapshot 语义
renderer 已读、忽略、浮层开关不参与远端 Trust 同步
```

Acceptance extends the existing HK05-HK07: position right of permissions, no old banner, first unread, open means read, close and reopen, keyboard exit, go review, ignore does not write Trust, new session unread again, pending cleared removes it. Desktop/narrow screen, Chinese/English and both themes verify the popover does not overflow; the real mobile remote-control chain records its verification boundary separately. Pending cleared, bundle change and session read isolation are covered by real Chromium acceptance of the shared component:

```bash
node --test packages/ui/test/browser/manual-review/pending/workspace-hook-pending.test.mjs
```

2026-10-26: Desktop Hook Trust E2E 3/3 and Chromium desktop/touch acceptance 8/8 passed, covering Chinese/English and both themes; the full record is in `docs/testing/conversation-session-e2e-coverage-matrix.md` HK05-HK07.

### D5. SessionStart is not re-run (core)

- When the first real SessionStart arrives, the untrusted declarations are skipped, and that event is over.
- A later prompt must not disguise an already finished SessionStart as a catch-up and run it.
- Trust established in the current task only affects later natural events; SessionStart takes effect at the earliest in the next new task/session.
- Delete the skipped digest, revision-at-skip and catch-up filter state, so a trust action never triggers execution of historical code in reverse.

### D6. Protocol-layer deletion list (bootstrap)

After the parked turn is gone, the following machinery retires as a whole (a hot spot of recent deadlock/timeout supervision bugs):

| Location            | What is deleted                                                                                                                                                                                                                                                                                                             |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `prompt-turn.ts`    | The whole review observer (`workspaceHookReviewProgress`, deferred/waiters, `observeWorkspaceHookReview`, etc.), the early-ACK branch (`requestAuthority: "workspace_hook_review"`), `monitorTurnStartedAfterWorkspaceHookReview`, the `admittableHookTimeoutMs` delay, `WORKSPACE_HOOK_REVIEW_SETTLE_GRACE_MS`, related types and the dual-authority clause in the header comment |
| `prompt-turn.ts`    | `observeAcknowledgedPromptInputFailure` (review-only, clean up all 3 call sites together)                                                                                                                                                                                                                                         |
| `handlers/queue.ts` | The review branch of `finalizeReviewedQueuePromotion` (delete after confirming no other caller)                                                                                                                                                                                                                                                 |

Kept: the review flow/controller/supervisor (generating immutable operation snapshots on demand), the `WorkspaceHookReviewRequested/Settled/Superseded` events and projection. Deleted: the standalone panel and the once/user-block branches; a flow timeout only expires the snapshot.

### D7. Compatibility

- snapshot field additive + default → parsing by old clients is unaffected.
- `requestWorkspaceHookReview` is sent only by the new UI; the desktop server and the UI are bundled at the same version, so no new capability negotiation is needed; the `workspaceHookReview` capability stays as is.
- headless CLI behavior is unchanged (it was already skip + diagnostics); desktop merges with its semantics.
- web-remote: the icon data source is the V4 snapshot, and the replayable chain carries it naturally; stream/queue/blocking request semantics are not touched.

## 4. Test plan (tests first)

- **core**: admission skip semantics (pending → no wait, the port reports pendingCount); SessionStart is also not re-run after a Trust change, a regression test.
- **shared**: snapshot field default parsing; the `requestWorkspaceHookReview` schema.
- **bootstrap**: command handler (idempotent flow reuse, always supervised); `WorkspaceHookAdmissionUpdated` recomputed after settle/toggle/revoke; projection writes/clears the snapshot field; prompt-turn no longer parks (rewrite the five cases starting at `v4-native-commands.test.ts:968` and the three cases in `v4-native-queue.test.ts` as "direct TurnStarted + AdmissionUpdated").
- **ui**: icon and popover show/hide, read/ignore idempotent key, go-review action; a Hook row shows "信任" (Trust) only when untrusted and a matching generation exists, and disappears after refresh on success; the old panel/status badge does not render; i18n zh/en parity.
- Manual: rewrite §1 of `docs/testing/workspace-hook-trust-manual-acceptance.md` as soft-gate acceptance.

## 5. Explicitly not done (this phase)

- Pushing pendingCount at session creation (before the first prompt): the first evaluation still happens in activate(); the icon appears at the earliest after the first message, consistent with the interception point of the old behavior.
- Batch selection, select all, and a revoke entry inside the settings page.
- A differentiated confirmation between "a hook the user just edited locally" and "a hook that came with the repository".
