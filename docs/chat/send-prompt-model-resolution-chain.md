# Current model resolution chain when sending a message

Updated: 2026-07-15

> **Historical chain audit, superseded by the Provider Refactor.** The workspace Provider Registry push,
> `runtimeModel` fallback, and App/CLI dual catalogs in this document are no longer the current implementation. The current model is resolved by the target Environment's
> Model Selection, Registry, and ModelFactory. For the current design see
> `docs/working-memory/provider-refactor/design/`。

V4 `sendText` carries no second UI decision about "which model this send uses". The model belongs to session config; a send only enters the same CLI session
after the config commands. This way the toolbar, queue, and runtime never separately hold model values that overwrite each other.

## Overall chain

```text
toolbar config action ─┐
                      ├─> configCommandBarrier（线性化用户操作）
composer sendText ─────┘
  -> V4 command ACK/admission
  -> 当前 session runtime config
  -> prompt turn
  -> ModelSelected/rows/snapshot 投影
```

## Existing session

When sending in an existing session:

1. `SessionPane.dispatchSendText` puts the send action behind the `configCommandBarrier`.
2. Model, thought, mode, and follow-up commands queued before it must complete first.
3. The `sendText` payload carries only the text, ready attachment references, and the explicit disposition for a held queue.
4. The CLI arbitrates start now, guide, enqueue, or require choice per the current `inputRouting`; the model still comes from the session runtime's
   current config.
5. The ACK only proves the admission result; the final UI closes out on the conversation projection.

So "switch model → send" uses the new model, while "send → switch model" cannot retroactively rewrite an already admitted turn. What is guaranteed here is the same-
renderer operation order, not a global client FIFO merging desktop continuous with web remote replayable.

## Draft first send

A draft has no formal session, so the model must be established at creation:

- Prewarm session exists: before the first send, align `draftConfigRef` to the prewarmed runtime again, then `sendText`.
- No prewarm: `createSession.config` carries provider/model/thought/mode/followupMode; with no attachments it can be
  submitted atomically with `firstInput`.
- After a successful first send, the draft pane binds in place to the returned sessionId; later reads only the snapshot config.

See `docs/chat/new-task-model-resolution-chain.md` for details.

## Busy and queue

The V4 queue is arbitrated inside the CLI command core; the old renderer-local conversation queue no longer exists:

- With `inputRouting.mode=enqueue`, accepted input enters the session's authoritative queue; the command does not copy the model.
- With `inputRouting.mode=choice`, ordinary input must carry `heldQueueDisposition`, otherwise the UI asks for confirmation.
- When queued input actually executes, it uses the runtime config already linearized and written into the session at that time.
- The product semantics of stop/held/auto-drain are decided by the snapshot and CLI queue handler; relay/main keep no queue.

This means switching models can affect queue items that have not started. The project currently has no product semantics of "each queued prompt pins the model at enqueue time";
docs and tests must not assume it.

## Provider recovery and failure

If a model config command returns `provider.notInRegistry`, the UI first syncs that workspace's provider registry, then resolves
`runtimeModel` and retries only once. If recovery still fails, it does not keep sending a prompt that looks like it uses the new model; the send barrier exposes the failure
to the caller. A config noop may proceed, because the runtime is already at the target value.

## Current code entries

- `packages/ui/src/v4/SessionPane.tsx`
- `packages/ui/src/v4/configCommandBarrier.ts`
- `apps/spark-cli/packages/bootstrap/src/zcode-protocol-v4/commands/handlers/session-flow.ts`
- `apps/spark-cli/packages/bootstrap/src/zcode-protocol-v4/commands/handlers/queue.ts`
- `apps/spark-cli/packages/bootstrap/src/zcode-protocol-v4/commands/prompt-turn.ts`
