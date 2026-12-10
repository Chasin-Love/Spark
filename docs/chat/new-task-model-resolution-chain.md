# Model Resolution Chain for a New Task

> New drafts, model and permission defaults, and the unfiled-task directory lifecycle follow the [unified design](../ui/project-task-draft-lifecycle.md): isolated by client, target host and project ID; the unfiled pending-send directory is consumed after the first send is accepted. This doc's other organization-state and execution-directory constraints keep applying.

Updated: 2026-07-16

In V4, a "new task" first appears as a draft pane not yet bound to a session. Model facts come from the renderer draft intent and the
last-selected config seed; only after the first send does the CLI session projection become authoritative. The old
`createTaskWithSessionControl` and legacy `runtimeModel` first-send chains are no longer the UI main path.

## Draft Config Source

Draft config is maintained by `useDraftConfigControl`:

1. mode is read from the renderer's draft mode preference, not from the workspace catalog as a persistent fact.
2. Model and thought prefer the global last-selected config tuple under that workspace identity.
3. The workspace `configOptions` provides the selectable catalog and validates the selection; when the catalog is not yet loaded,
   `prepareWorkspaceWithForgeSessionService` is responsible for hydration.
4. The user's explicit selection this time is written into the reactive draft intent, taking priority over the initial seed and async catalog replies.
5. `followupMode` comes from app settings and is passed with the create config.

The last-selected model and thought are an inseparable tuple:

- thought must be filtered by that model's capabilities; a global independent thought must not be applied to another model;
- a cross-model intent clears thought first, letting the target runtime decide the actual default/compatible level;
- when an external custom provider's last model is still usable, the Z.ai/BigModel family's connection memory must not override it;
- when the last model belongs to the current family, Coding/Team Plan only constrains the provider and available models within that family;
- when the current Plan provider is temporarily unavailable, do not fall back to an old connection of the same family.

All workspace-level isolation uses `workspaceKey = workspaceIdentity?.trim() || workspacePath`; file and command
execution still uses `workspacePath`.

## Explicit Selection and Preference Confirmation

A draft switch updates the intent first; with a prewarmed session, a V4 CAS is then sent to the explicit `targetSessionId`. Preference writes follow:

```text
draft intent: { model: B, thought: null }
  -> switchModelConfig(target prewarm session)
  -> accepted/noop: last-selected = { B, null }
  -> state.updated: last-selected = { B, actualThought }

synthetic empty thought ----------------X
failed/stale/superseded ----------------X
historical session snapshot -------------X
```

pending intent binds the initiating session; a late ACK or projection cannot override a newer user selection. When the user explicitly selects a non-empty thought,
accepted/noop submits the complete `{ model, thoughtLevel }`. Automatic fallback, opening a historical session, App restart and
background selected-key migration do not constitute a user selection.

A family connection switch in Model Settings also does not equal picking a model in the chat toolbar: when the current draft uses a model outside the family that is still usable,
keep the original draft session; only when the draft belongs to the changed family, or the current model is no longer recognized, close the unused deferred
session and rebuild per the target connection. Concrete models still usable within the target Plan stay kept.

## Prewarm Path

The draft pane creates a purely in-memory, deferred draft session in the background:

```text
draft pane mount
  -> createSession { workspaceId, config: initialDraftConfig }
  -> CLI creates the deferred session (not persisted to SQLite, not in sessions-index)
  -> conversation snapshot arrives
  -> if the draft intent has updates, align config with CAS again
  -> first-send sendText
  -> promote, the pane binds the sessionId in place
```

Switching away before a prewarmed session is used calls `deleteSession` to clean up. While creation is still in flight, after the ACK arrives only a conditional cleanup of the
`deferred` session is allowed; once the first send has promoted to `immediate` it must not be deleted by a late cleanup. Before submitting the prepare result,
re-check the pane/session binding, avoiding an old workspace reply overwriting an already-created task.

## First-Send Path

The first send executes by this priority:

1. With a prewarmed session: wait for the config barrier, then run `sendText` on the prewarmed session; promote and bind after accepted.
2. No prewarm and no attachments: run
   `createSession { workspaceId, config, firstInput: { text } }`, the config must be applied before firstInput.
3. No prewarm and attachments ready: create an empty session first, then submit attachment references with `sendText`; clicking send does not start the upload.
4. Draft slash commands needing a session, like `/goal`: reuse the prewarmed session, or create an empty session, then dispatch the command.

`buildDraftCreateConfigPayload` merges the current intent, app follow-up settings and the synchronously readable initial config. Values the user explicitly wrote
into the draft take priority, avoiding falling back to the builtin model when catalog hydration finishes after an immediate first send. The first send goes through the same config barrier,
and cannot bypass the latest model/mode/thought command.

## CLI Creation Semantics

After `commands/handlers/session-mgmt.ts` creates the deferred session, before the first input it calls
`applyRequestedSessionConfig`：

- The requested config overrides the runtime defaults;
- across models, install/resolve the provider client and adopt the actual thought the target model supports;
- mode accepts only `build | edit | plan | yolo`;
- a non-default follow-up mode is written into the runtime;
- events like `ModelSelected` / `SessionModeChanged` let the projection cold-resume.

When applying config fails, the create ACK can still succeed, and the session keeps the runtime defaults with a warn recorded. So the UI's prewarm and first-send
barriers still check the config ACK and the final projection, not just trusting the local selector.

If the last-selected tuple is no longer resolvable in the current registry, the renderer does not write a separate fallback from the menu's first item.
`createSession` uses the available runtime defaults; when the registry changes after session creation, the Agent runs the same fallback at the idle/next-turn
safe boundary, and calibrates the draft projection with the `ModelSelected` of the target model's actual thought.

## Multi-End Boundaries

Desktop and phone attach to the same shared-host/CLI session fact. The difference is only in topic delivery: desktop is continuous,
phone remote-control is replayable recovery. relay/main does not create another draft runtime, nor save draft models or a session
queue. The remote link must carry `workspaceIdentity` and `remoteSessionId` throughout.

## Current Code Entries

- `packages/ui/src/v4/composer/useDraftConfigControl.ts`
- `packages/ui/src/v4/composer/useDraftSessionPrewarm.ts`
- `packages/ui/src/v4/composer/draftGlobalModelSeed.ts`
- `packages/ui/src/v4/composer/modelConfigPreferenceConfirmation.ts`
- `packages/ui/src/hooks/workspacePrepareModelPreference.ts`
- `packages/ui/src/v4/SessionPane.tsx`
- `packages/ui/src/lib/forgeModelPreference.ts`
- `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/commands/handlers/session-mgmt.ts`
- `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/commands/handlers/model-config.ts`
