# CUA `request_access` real-time permission onboarding spec

- Date: 2026-08-25
- Status: implementing
- Related: producer `zcode-cua` !576, consumer `z-code` !2315

## Product contract

`request_access` is a read-only permission snapshot, never directly triggering a native prompt. The Producer provides a versioned state in the
macOS success result's namespaced `_meta`; the Consumer generates one permission observation only when official-CUA authority, the exact tool name, strict
schema and a local `desktop-continuous` live event all hold at once.

```text
live official request_access
  -> typed metadata
  -> authority-gated CLI projection
  -> desktop-only live observation
  -> fresh Host status
  -> Spark confirmation
  -> fresh Host status
  -> existing onboarding
  -> Helper restart + refresh

history / recovery / mobile / remote / ordinary error -> no side effect
```

## State and side effects

- Accessibility's `denied` and `stale` and Screen Recording's `denied` are confirmed missing; `unknown`
  does not trigger that permission's onboarding.
- Every local live task managed by the current desktop window can trigger, no task visibility or currently active workspace required.
- The same `workspaceKey + sessionId + turnId + missingPermissions` is confirmed only once; concurrent observations merge while a
  confirmation or onboarding is in progress. A future new turn's new `request_access` may remind again.
- `getStatus(..., {includeFunctionalProbes:false})` is called both before and after confirmation, and only fresh state decides the permission list.
- When both are missing, the order is fixed as Accessibility, then Screen Recording.
- A user cancel does not open system settings; after returning from authorization, only the matching Helper restarts per the existing owner contract and state refreshes.
- No conversation command is called, no automatic continuation, and `request_access` or earlier actions are not replayed.

## Delivery and identity boundaries

- Wire observations are generated only from live `ToolCallResult`s, never entering snapshot, transcript or recovery.
- `desktop-continuous`'s trusted renderer may subscribe; `web-remote-replayable` returns empty events.
- `workspaceKey = workspaceIdentity?.trim() || workspacePath` is used for isolation; execution and Helper queries keep using
  `workspacePath`. Workspaces carrying `remoteSessionId` or a remote identity are pruned outright.
- Third-party same-named MCPs, malformed metadata, plain `permission_denied`, historical
  `CUA_PERMISSION_REQUIRED` text and the Tool Card JSON parser can never trigger it.

## UI

The global ConfirmDialog and existing onboarding are reused, adding no new modal system. The copy explains the running computer-use task
needs macOS permission, with actions "前往授权 / 暂不授权" (go authorize / not now). Background windows only queue the confirm dialog, never stealing focus.

## Verification

- Producer: metadata schema, text unchanged, read-only/cross-platform fail closed.
- Core/Protocol: authority, tool name, strict schema, live-only and clientMode boundaries.
- UI: fresh-state double-check, concurrent merging, same-turn dedup, cancel/confirm, Helper restore and zero task replay.
- E2E: representative cases for background tasks, cold restore, mobile replayable and plain errors.
