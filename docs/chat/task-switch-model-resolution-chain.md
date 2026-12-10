# Current-model resolution chain after a task switch

Updated: 2026-07-17

In V4, a task/session switch is a pane binding and topic subscription switch. The current model is no longer multi-level guesswork by the renderer from task meta, message history, and
workspace defaults; `ConversationSnapshot.config` is the sole display authority for the bound session.

## Switching and subscription

```text
Sidebar sessions-index summary
  -> pane binds sessionId
  -> subscribe conversation/<sessionId>
  -> initial snapshot (or replayable recovery snapshot)
  -> ConversationProjectionStore atomic replacement
  -> SessionPane / V4ComposerToolbar read snapshot.config
```

- `sessions-index` only provides list summaries, phase, lightweight interaction counts, etc.; it does not provide the full conversation config.
- The conversation snapshot contains rows, phase, config, inputRouting, actions, and control; the UI does not assemble a new session's first frame
  from the old session's store cache.
- Snapshots are validated by subscription/generation/seq. A gap triggers recovery; late online frames during recovery must not overwrite the new
  snapshot。
- Desktop uses online continuous frames, mobile remote uses replayable recovery; both converge to the same terminal snapshot.

## Model display and recovery

Before the snapshot arrives the toolbar is in a not-ready state and does not masquerade the workspace default model as a historical session's model. After it arrives:

1. `snapshot.config.provider/model/thought` decides the current display.
2. The workspace `configOptions` only provides the selectable catalog and provider metadata.
3. The UI never writes back to the session based on whether a model is "still visible"; entitlement loading, menu filtering, and sorting only affect the catalog display.
4. If the current model has been deleted from the Agent workspace registry, the Agent picks a fallback at a safe boundary — idle or the next turn admission — by
   `default → last-used → catalog first`, and uses `ModelSelected` to atomically project model, actual thought,
   and thoughtLevels.
5. Before and after the snapshot arrives, the renderer must not send the menu's first item as an automatic switch; an explicit user selection goes through exactly one
   `switchModelConfig`, settled by revision/CAS and the Agent projection.

On cold recovery the CLI rebuilds the projection and runtime config from persisted message/part/session facts. `rowId`, the renderer
store, and the sessions-index summary are none of them the persisted model authority.

## Workspace and session isolation

- Existing session: the model comes from that session's runtime/projection.
- draft pane: the model comes from the draft seed and workspace default until createSession establishes session authority.
- Switching sessions does not write the draft workspace default into a historical session.
- Workspace identity uses `workspaceIdentity?.trim() || workspacePath`; remote recovery must also preserve
  `remoteSessionId`, and must never reuse a subscription, cache, or provider registry by path alone.

## Differences on reopen

Reopening may hit the local projection store's UI cache and display faster, but the subscription must still be calibrated with an initial/recovery
snapshot. Whether the CLI record is still in memory only affects recovery cost, not the model source; after a runtime epoch change the subscription must be redone,
and the old projection must not keep being sent as authoritative.

## Current code entries

- `packages/ui/src/v4/SessionPane.tsx`
- `packages/ui/src/v4/conversationProjectionStore.ts`
- `packages/ui/src/v4/agentConversationTransport.ts`
- `packages/ui/src/v4/composer/V4ComposerToolbar.tsx`
- `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/transcript-hydration.ts`
- `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/conversation-topic-publisher.ts`
- `apps/spark-cli/packages/bootstrap/src/forge-protocol/workspace-model-catalog.ts`
