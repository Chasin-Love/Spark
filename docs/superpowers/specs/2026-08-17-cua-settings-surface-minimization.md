# CUA Settings Surface Minimization (Helper State and Experimental Switches Removed)

- Date: 2026-08-17
- Status: implemented (paired with MR z-code!2068)
- Scope: CUA-related surfaces only; no non-CUA settings or other feature areas touched

## Background

The Helper instance isolation design of 2026-08-15 (zcode-cua `docs/refactor-port-specs/CUA-HELPER-INSTANCE-ISOLATION-PLAN.md` step 7)
exposed controller state/takeover/stop to the permission service and rendered two pieces of UI on desktop:

1. The Input controller row of the 「电脑控制」 (Computer Control) section on the settings page (owner badge + Take control/Stop buttons);
2. The permanent status capsule `CuaControllerStatusControl` in the workspace title bar.

The settings page also gained three Helper startup switches (Agent pointer feedback / Picture-in-Picture /
Background mode). Product review conclusion: all of these surfaces are redundant:

- Helper run state has no actionable value for the user (permission guidance has its own state row, and failures self-heal through the restart chain);
- the controller lease is a Helper-side safety arbitration mechanism that works automatically; the user does not need manual take/stop;
- Agent pointer feedback and Picture-in-Picture can just default to on; no product scenario needs the user to turn them off;
- Background mode (AX-only, no focus stealing) does not fit the current interaction model and is no longer offered.

## Target Behavior

### Settings Page (macOS / Windows Converge)

The 「电脑控制」 (Computer Control) section keeps only:

1. the master switch (zcode-cua plugin enablement, linked with MCP + skill);
2. the two permission rows for macOS Accessibility / Screen Recording (with Grant guidance and, when stale, the
   Helper restart + restart Spark fallback, following the current recovery chain, unaffected by this change).

When unauthorized, the action order on the right of a permission row is fixed as `[Open… button] [status badge]`; the button and the status belong to the
same control area, and the Open button is no longer placed in the detail area below the row. The stale Helper/Spark
restart recovery actions stay in the detail area but do not render the Open button again.
This wide control layout is only used for the Computer Use permission rows: wide screens use a 280px action column with button and status not wrapping;
narrow screens switch to a single column, moving the whole control area below the description. Other `SettingsRow` keeps using the 192px action column.
The Open action reuses the button visuals of the MCP "open authorization": `link` size, blue link state, ExternalLink icon;
small screens keep only the icon while still exposing the full action name through `aria-label` / `title`.

Removed rows: the Helper run-state row (version/path/Running badge/restart icon), the Input controller row,
the Agent pointer feedback row, the Picture-in-Picture row and the Background mode row.

### Title Bar

Remove `CuaControllerStatusControl` and its wiring in `WorkspaceHeader` /
`WorkspaceHeaderActionSection` as `showCuaControllerStatus`. No CUA status appears in the title bar
anymore.

### Runtime Defaults (No Longer Configurable)

| Capability | Before | Now |
| ------------------------------------- | ------------------------------ | ------------------------------------------ |
| Agent pointer overlay (ghost cursor) | `cuaGhostCursorEnabled` default on | always on (producer product factory fixes true) |
| Picture-in-Picture floating window | `cuaPipMode` default on | always on (producer product factory fixes true) |
| Background mode (no focus stealing) | `cuaBackgroundMode` default off | removed (the host no longer passes that startup parameter) |

### Settings Storage

The three keys `AppSettings.cuaGhostCursorEnabled` / `cuaPipMode` / `cuaBackgroundMode` are deleted from
`packages/shared/src/protocol.ts` and `validationAppSettings.ts` (full + patch schema).
Old keys in existing user configs are naturally ignored by zod strip semantics, with no migration.

## Boundaries (Explicitly Not Done)

- **The controller lease itself stays**: the user-level lease arbitration on the zcode-cua Helper side (multi-instance coexistence,
  only the owner may dispatch side effects and overlay) is a safety mechanism; this round only removes the manual UI on desktop.
- **The desktop controller facade is retired**: producer 0.5.7 has deleted `takeController/stopController/getHelperStatus` from
  `ICuaPermissionService`, and z-code deletes the zero-call implementation in sync. The raw broker
  controller protocol, lease/admission and the explicit takeover safety mechanics inside the Helper are unaffected.
- The permission guidance flow (onboarding, recovery after returning from authorization, stale verification, restart Spark fallback) is unchanged;
  the `restartHelper` / `getStatus` service surface is unchanged.

## Impact List

- UI: `packages/ui/src/CuaControllerStatusControl.tsx` (deleted),
  `WorkspaceHeader*.tsx/shared.ts` (unwired), `settings/ComputerUseSection.tsx` (rows deleted +
  helper heartbeat polling deleted), i18n keys `settings.computerUse.controller*/pipMode*/backgroundMode*/
ghostCursor*/helper{Label,Running,NotRunning}` (deleted in zh and en in sync).
- Protocol/validation: the three `AppSettings` keys deleted.
- services: the producer product factory fixes ghost cursor/PiP=true, and `node.ts` no longer passes fake dynamic
  getters; the desktop controller query/command facade is deleted, keeping the raw broker controller safety boundary.
- Tests: delete `cuaControllerStatusControl.test.ts`; rewrite
  `computerUseWindowsSettings.test.ts` (asserting the converged row set),
  `computerUseNoAutoPermissionModal.test.ts`、`workspaceHeader.test.ts`、
  `appSettings.test.ts`; change `cuaGhostCursorSettingsWiring.test.ts` to lock the "always on" wiring.

## Verification

- `pnpm vitest run` (the CUA-related suites of ui/shared/services)
- `pnpm typecheck`、`pnpm lint`
- The three integrity gates (skill-sync / version-coherence) stay green on the merge base
