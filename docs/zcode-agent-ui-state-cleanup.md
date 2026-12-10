# Spark Agent UI State Consolidation Record

## Goal

The UI layer keeps only view state and necessary short-lived optimistic state; the true session/runtime state is held by the Spark Agent and the Spark Protocol V4 projection. New changes must not expand around old protocol naming.

## Current Consolidation

- The old `workspaceInitByProvider` has collapsed into a single `workspaceInit`.
- `setWorkspaceInitState` / `setWorkspaceInitAttempts` no longer take a provider parameter; write semantics are now workspace-level init state.
- `getWorkspaceProviderInitState` is replaced by `getWorkspaceInitState`, so the UI stops expressing multi-agent init state.
- The default workspace state uses a stable singleton reference, so selectors whose workspace bucket was never written do not produce different snapshots on consecutive reads.
- `taskStatus` / `taskError` are removed from the workspace root state. The draft state keeps the short-lived `draftRuntime`; an existing task's displayed state is uniformly derived from the active task runtime via `getWorkspaceDisplayedTaskState`.
- `availableModes` / `currentModeId` are removed from the workspace root state. The UI derives mode state from `configOptions` via `getWorkspaceModeState`; `setAvailableModes` / `setCurrentModeId` survive only as a `configOptions` patch compatibility layer for old entries like `mode_update`.

## Follow-up Direction

- `configOptions` keeps aligning with `ZCodeSessionSettingsState`; the UI adds no more independent model, mode or thinking-level mirror fields.
- `queuedPromptsByTaskId` and replayable mirror state will later move to the Spark session runtime / host command queue.
