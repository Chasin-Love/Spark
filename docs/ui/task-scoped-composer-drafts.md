# Task-scoped composer drafts

## Background

The chat composer's unsent state must be isolated by task, not follow the current component instance. After the user types text, adds attachments or context chips in task A, switches to task B, then back to A, they should see A's own draft; task B likewise.

## Cache boundaries

- Workspace isolation uses `workspaceKey = workspaceIdentity?.trim() || workspacePath`.
- Draft scope uses `taskId`; the new-task state uses `null`, mapped to `__draft__` in the store.
- Each scope caches the full composer draft: text, plain attachments, code comment, web element context, and local revision.
- On desktop restore, replaying the Lexical editor JSON snapshot takes priority, keeping mention / token nodes; old drafts or missing snapshots fall back to plain-text restore.
- Transient UI state such as focus, drag highlight, and prompt-enhance loading never enters the draft cache.

## Persistence rules

- Current renderer memory saves independently per workspace/task; switching tasks, unmounting, page hiding, entering/exiting composer edit mode, and first-send task promotion all save/restore.
- During composer edit mode ([Composer 编辑态 (composer edit mode)](composer-edit-mode.md)), the original draft (including draft-level model, reasoning, mode, Plan) is stashed, and the persistence target stays the stash; edited content is not written to localStorage. The stash is restored on cancel or successful submit; after refresh or restart the edit state is discarded and only the original draft is restored.
- The typing hot path only updates Lexical, the local ref, body-empty derived state, and revision; it does not write parent draft state or localStorage per character; Windows IME composition intermediate states obey the same boundary. The full draft is saved or cleaned at the 350ms typing-quiet window, or at task switch, unmount/hide, prefill/queued edit, first-send promotion, or send failure/success boundaries after merging the latest body, avoiding high-frequency re-renders or synchronous storage writes from large attachments, long text, and many draft scopes.
- Before the quiet window arrives, submit, mode/model switch, and lifecycle flush must read the latest body from the current Lexical/ref; the send gate, actual message, Prompt History, `submittedDraftText`, and the send transaction must reuse the same Lexical snapshot and must not fall back to a stale `textRef` mid-composition. Ordinary async callbacks must validate both the scope key and the non-reusable incarnation generated on each scope entry; an A₁→B→A₂ A₁ callback must not overwrite A₂ just because the key matches again. An old scope's ordinary delayed callbacks are still rejected by the current-scope guard; only the one-shot lifecycle commit captured by that scope's effect setup may write back to its own persistence target, and it must never update the new scope state. The send transaction must capture the submitting scope's incarnation, persistence target, and body mutation revision at claim time; failure restores to the original scope only if that scope has had no new body since, and write suppression lifts immediately after restore completes. accepted/duplicate/authoritative settle the original scope by revision only; rejected/failed/discarded release the transaction after restoring the body that still belongs to this submission; a query unknown only means no hit yet and does not end the submission. compositionend only publishes the final body to the parent draft owner; the candidate phase does no per-keystroke body projection, but only updates the raw/trimmed booleans the send controls need, keeping candidate-phase button behavior. Explicit lifecycle boundaries such as task/workspace switch, page hide, or unmount must read the Lexical current candidate snapshot directly and save through the persistence target captured by the old scope, never losing the body because the React text ref has not updated. The candidate phase only allows body-free first-input timing signals, keeping the `input_first_char_time` monitoring scope.
- Desktop restart restore uses a small JSON cache in localStorage; the key must include the workspace key to avoid cross-wiring remote workspaces on the same path.
- Plain attachments persist only recoverable references: file attachments with `localPath` can be restored; browser `File` objects without a recoverable path are not copied into app storage, are dropped on restart, and the user is prompted to re-add them.
- Deleting a task or a successful send cleans the corresponding draft, so old attachment references do not appear in later sessions.

## Submit and query handoff (2026-10-28)

Send and restore query may run concurrently: while the Host is still preparing the send, a CLI query may return `unknown` first.
It does not prove command failure, issues no terminal resolution, and deletes no pending record or settlement subscription.
The record keeps being closed by accepted/duplicate, explicit failure, authoritative projection, or the existing TTL; there is no automatic resend.

The draft transaction is the sole state owner of claim/restore/finalize. finalize runs exactly once; a late
transport exception after success must not restore the sent body. Composer no longer maintains separate claimed/resolved/settled flag sets.
ACK, authoritative projection, and the send Promise return share one idempotent settlement entry; a command-free local slash success keeps
using that entry. Scope incarnation, body revision, and the frozen Lexical snapshot keep protecting new input.
Body restore after disconnect-unmount-remount keeps reusing the existing module-level settlement subscription, with no new persistent state or timers.
Navigation after first-send acceptance must use the draft owner's handoff result: when the original scope has switched away or changed incarnation, no stale navigation runs,
nor is the new draft modified; the accepted task is still kept per the original command.

```text
提交 → claim → 等待命令结果 ── unknown → 保持待确认
                         ├─ accepted / 权威投影 → finalize 一次
                         └─ 明确拒绝 → restore + release
传输异常 → 恢复原正文但保留待确认 → 迟到接纳仍可结算
```

Regressions CST01–04: clearing and placeholder on a natural single Enter; query arriving before success; typing during send;
new-draft isolation after switching away during send. Desktop and phone share the same settlement code; phone Enter newline / button send and
continuous/replayable transport semantics stay unchanged. ACK loss and remount keep being verified by scenario R3A-B-07.
CST05 verifies phone button first-send clearing and placeholder handoff through real Web pairing, keeping Enter newline and light/dark themes.

## Input responsiveness regression (ZCT-2112490732581797888)

A Windows Chinese IME produces multiple composition updates before one candidate commit. If each update synchronously serialized both full texts, committed the `SessionPane` draft, and read/wrote the whole localStorage, the renderer would block, with text and backspace appearing only after hundreds of milliseconds. Input display is owned directly by the Lexical DOM; the parent draft only receives the merged final snapshot.

```text
字符 / 退格 / IME 中间态 → Lexical + text ref + revision
                                      │
                                      ├─ raw/trimmed 布尔量 → 发送控件状态
                                      │
                                      ├─ 350ms 静默 → current-scope commit
                                      │
                                      └─ scope 切换/卸载 → scope-bound lifecycle commit
                                                               │
                                                               ▼
                                                   只写目标 scope 草稿
```

Regression verification must separately cover plain characters, backspace, composition final commit, task/workspace switch, window hide/unmount, and send success/failure. The unit gate uses parent commit and storage write counts, not machine-dependent timings; Windows runtime candidates additionally record real keypress key-to-paint distribution, long tasks, and CPU profiles. CLI/session logs contain no renderer input, React commit, or paint, and cannot alone attribute input jank.
