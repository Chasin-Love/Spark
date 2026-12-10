# Model Chain Current Audit

Updated: 2026-07-17

> **Historical audit, superseded by the Provider Refactor.** This document records the pre-migration App Provider Snapshot,
> `runtimeModel` fallback and workspace catalog chains, not the current implementation. Current model facts are produced jointly by the target Environment's
> Effective Provider Config, Model Config Rules, Provider Registry and ModelFactory;
> for the current design see `docs/working-memory/provider-refactor/design/`.

This document summarizes the following four current chains and records the complexity and gaps that still exist:

- `docs/chat/task-switch-model-resolution-chain.md`
- `docs/chat/new-task-model-resolution-chain.md`
- `docs/chat/manual-model-switch-resolution-chain.md`
- `docs/chat/send-prompt-model-resolution-chain.md`

## Audit Conclusions

V4 has deleted the old main chain where "UI task config, task meta, workspace default, session snapshot and the runtimeModel cache jointly decide
the current model at multiple levels". The current boundary can be summarized in three layers:

```text
draft preference / workspace provider registry
  -> createSession.config or prewarmed session CAS
  -> CLI session runtime config (sole write authority)
  -> ModelSelected (shared by user switching and registry fallback)
  -> ConversationSnapshot.config (read-only projection)
  -> V4 toolbar
```

An existing session's model authority is the CLI runtime; draft preference only decides a new session's initial value; the UI catalog only decides what can be selected. Sending
no longer carries an independent model; config and send are ordered through the same barrier.

## Complexity That Must Be Kept for Now

| Complexity                      | Why it is kept                                       | Boundary                                                                                           |
| ------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| workspace provider registry     | custom provider credentials and model metadata live on the app/service side | synced by workspace identity and remote session                                          |
| `runtimeModel` one-shot fallback | installs a client overlay while the CLI registry has not seen the new provider yet | retries only once after `provider.notInRegistry`                     |
| service `runtimeModel` derived cache | provider header/capability hot refresh needs model run config | rebuilt in decision order after accepted/noop; duplicate is not written; the Agent validates model+thought and it is not allowed to carry switching intent |
| draft prewarm                   | avoids creating a session ad hoc on first send and slow workspace-default writes | deferred, in-memory, cleaned up if not promoted                                            |
| draft global seed               | a new draft continues the user's last selection        | cannot override this draft's explicit selection                                                      |
| Agent registry fallback         | historical sessions whose model was removed from the registry can still continue | the Agent decides by default, last-used, catalog-first and publishes the projection; the UI does not write |
| config command barrier          | prevents "switch model → send immediately" reordering | only linearizes this renderer's admissions, no cross-client global FIFO promised                       |

## Deleted Old Fact Sources

The following concepts may still appear in June 2026 historical plans, test migration records or compatibility adapters, but no longer decide the V4 conversation's
current model:

- `ChatInputToolbar` / `useToolbarModelChange`'s active-task branches;
- `useForgeChatSendPrompt`'s resume hint parsing;
- `taskConfigOptionsByTaskId` as conversation config authority;
- renderer-local busy prompt queue；
- `session/setModel`, `workspace/setDefaultModel` as V4 session write entries;
- deriving the toolbar's current value from a message's last model or task meta.

`forgeSessionStore` still serves the workspace shell, task list, unread state, compatibility service projection and draft catalog; that does not mean it still owns the V4
conversation transcript or session config.

## Verified Invariants

1. A bound session's toolbar value can only be confirmed by the snapshot config.
2. A draft's explicit selection beats the asynchronously hydrated global seed.
3. `createSession.config` is applied before `firstInput`; a prewarmed session re-aligns before its first send.
4. When switching across models, the source model's thought is not force-written onto the target model.
5. Same-value config is a noop; stale revisions get bounded retries; provider registry recovery retries only once.
6. `sendText` carries no second model selection, and queued input does not pin the model at enqueue time either.
7. desktop continuous and mobile replayable share session facts but keep different delivery/recovery mechanisms.
8. The relay and desktop main store no conversation business state like model, queue or snapshot.
9. Automatic fallback after provider-registry invalidation is decided only by the Agent; the UI model menu is a catalog projection and does not write the menu's first item back to the session.
10. Automatic fallback and manual switching share `setModel → actual thought → ModelSelected`; model, thought and capability catalog cannot be published separately.
11. create/resume/fork, legacy writes, V4 writes, registry fallback and runtime refresh share the same session
    model-config critical section; an old runtimeModel inconsistent with the current model/thought can only be ignored, never written back as a selection.

## Current Gaps

- The context window switch guard has not been migrated back to V4; a running session currently allows direct model switching.
- `createSession.config` application failure uses the semantics "session created successfully, config degraded to runtime defaults"; exposure of the deviation relies on UI barriers, logs and
  later snapshots, so an accepted create cannot be simplified to "the specified model definitely applied".
- Multiple clients configuring the same session concurrently only converge via revision/CAS; there is no product semantics of "one client permanently owns the model selection".

## Audit Entries

- `packages/ui/src/v4/SessionPane.tsx`
- `packages/ui/src/v4/composer/useDraftConfigControl.ts`
- `packages/ui/src/v4/composer/useDraftSessionPrewarm.ts`
- `packages/shared/src/forge-protocol-v4/command.ts`
- `packages/shared/src/forge-protocol-v4/snapshot.ts`
- `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/commands/handlers/model-config.ts`
- `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/commands/handlers/session-mgmt.ts`
- `apps/spark-cli/packages/bootstrap/src/forge-protocol/workspace-model-catalog.ts`
