# Chat Message Queue (current facts)

The chat queue's single source of truth is each workspace CLI's runtime command queue, projected to all clients through `ConversationSnapshot.queue`. The renderer keeps no accepted queue, and there are not two product orderings like a desktop renderer queue and a phone host queue.

## State chain

```text
desktop / mobile input
  -> V4 command admission
  -> inputRouting: startNow | enqueue | guide | choice
  -> CLI runtime queue
  -> ProductProjection.queue
  -> snapshot/delta
  -> queue UI
```

While running, both ordinary `sendText` and `sendGoalCommand` are queued only if CLI admission decides so. New input under a held queue must carry the user's choice for handling the existing queue; the UI must not guess whether to clear or keep it.

## Operations

| User action | V4 command      | Authoritative result               |
| -------- | ------------------ | -------------------------------- |
| Delete     | `deleteQueueItem`  | projection removes the queue item  |
| Edit      | `lockQueueItemEdit` → `editQueueItem` / `releaseQueueItemEdit` | frozen in place while editing; replaced in place and unlocked on submit, unlocked on cancel |
| Send now   | `sendQueuedNow`    | CLI consumes by stop barrier/priority rules |
| Reorder    | `reorderQueueItem` | projection returns the new order   |
| Auto-drain | `setAutoDrain`     | snapshot updates the auto-drain state |

The UI may give a brief pending/disabled cue on click, but must not only change its local array. On refresh, pane switch, or desktop and phone online together, the snapshot/delta always wins.

First-party desktop, Web, and phone UIs reuse the bottom composer for "edit"; while editing, the queue item stays in place, frozen by the CLI.
For the full interaction, draft staging, invalidation handling, and lock release, see [Composer 编辑态](composer-edit-mode.md) (composer edit mode).

```text
点击编辑(queueItem, sessionId, workspaceKey)
  -> composer busy（上传中/发送中）? 是: 不发 command，提示稍后再试
  -> lockQueueItemEdit(queueItemId, editorId)，目标行显示 pending
       ├─ reserved / 已被锁 / noop / failed -> 不进入编辑态，提示原因
       └─ accepted（且仍是原 session + workspaceKey）
            -> 暂存当前草稿（stash），composer 载入原 kind + text + AttachmentRef[] + 模型/mode/Plan 配置
                 ├─ 取消 -> releaseQueueItemEdit -> 恢复 stash
                 ├─ 发送 -> editQueueItem(内容, 附件, 配置, editorId) 原地替换并解锁 -> 恢复 stash
                 └─ 项被删除/被其他端解除 -> invalid，发送作为普通新消息
```

A frozen item keeps its `queueItemId`, `sourceCommandId`, position, and kind. Auto-drain pauses at a frozen item, and items behind it keep waiting in order;
a frozen item cannot be deleted, reordered, or sent now; other items are unaffected. The lock lives only in CLI memory and is never released by timeout.

`workspaceKey = workspaceIdentity?.trim() || workspacePath`. The edit state binds to the session and workspaceKey at click time;
when switching task/workspace before the ACK returns, the old payload must not be written into the new composer, and `releaseQueueItemEdit` fires immediately.

Plain text and goals can be edited; a goal shows as `/goal ...` and keeps its kind on submit. `compact` still has no edit entry. Attachments show, in their queue
order and as complete `AttachmentRef`s, as ready session-owned chips, and are not re-uploaded/adopted on submit; the edit state can append attachments
just like an ordinary send. The model, reasoning, mode, and Plan recorded on the queue item load into the toolbar, and user changes are written back in place with `editQueueItem`.

When the queue has a single item, the target row keeps the same DOM through the whole path from clicking edit to entering the edit state: it first shows locking pending, and after the lock is accepted
it becomes the "正在下方编辑" (editing below) placeholder directly, never returning to a normal row in between (re-lighting or exposing action buttons); once the placeholder appears it does not roll back, and during editing that row
is not removed. The lock ACK and the `editLock` projection have no guaranteed order: when the ACK arrives first, the initiator's local edit state shows its own placeholder, and the projection confirms afterward;
no timers or fixed waits are used. The composer loads the body only once, after the lock is accepted; the height changes only once after loading. Short text, multi-line, and
attachments follow the same ordering. The corresponding E2E (B09g) starts DOM/frame sampling before the single click and verifies the desktop draft stays unchanged when the phone initiates the edit.
An image without a local object URL shows its filename and a type icon; no thumbnail download protocol is added.

The edit state and stash stay renderer-local and are never written into the conversation snapshot, relay, or main process; other desktop or phone clients only see the
authoritative `editLock`, and can manually "解除" (release) it.

A `compact` queue item shows only the `/compact` command text, with no maintenance-command icon before the text. It stays distinct from ordinary messages through its "run now" button and non-editable behavior.

`guide` is guidance semantics for the active turn and is not offered for edit, delete, or send-now as an ordinary queue item. Stop only stops the current execution; whether the queue is held/draining is expressed explicitly by the CLI projection. Goal pause, resume, and queue drain are also arbitrated uniformly by the CLI reducer/handler.

## Current entries

- Schema：`packages/shared/src/forge-protocol-v4/command.ts`、`snapshot.ts`
- CLI handlers：`apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/commands/handlers/queue.ts`
- UI：`packages/ui/src/v4/SessionPane.tsx`
