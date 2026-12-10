# Spark Computer Use permission settings entry

## Goal

Spark CUA's macOS product permission principal must be the external `ZCode Computer Use.app`. The settings page keeps a user-initiated
permission entry; a local desktop continuous official `request_access` live result may, after trusted-Host confirmation, reuse
the same onboarding. Chat errors, tool card text, and the PermissionDialog carry no CUA permission side effects. After plugin
enablement succeeds, only the status refreshes; no permission UI opens automatically.

## Interaction

- The Computer Use settings page provides two permission entries: Accessibility and Screen Recording.
- After the 2026-08-17 settings surface convergence, the settings page no longer shows the Helper runtime/identity row or the Input controller row;
  the section is left with the master toggle + two permission rows (see
  `docs/superpowers/specs/2026-08-17-cua-settings-surface-minimization.md`）。
- The legacy draggable Helper tile's IPC chain (Prepare/StartCuaHelperPermissionDrag)
  was deleted in the 2026-08-16 audit — zero renderer call sites; authorization onboarding uniformly goes through `openCuaPermissionOnboarding`.
- The Accessibility entry raises the Helper and lets the Helper itself trigger the macOS Accessibility prompt. Screen
  Recording has no equivalent prompt API and only opens the corresponding system settings page.
- When a background task's official `request_access` clearly reports missing permission, the window-level listener first read-only re-checks Helper status, then shows the
  Spark ConfirmDialog. After the user confirms, it re-checks again and opens the still-missing items in Accessibility → Screen Recording order;
  cancel, a duplicate result this round, already-restored status, unknown, or unavailable never open system settings.

## Boundaries

- The authorization target is fixed at `${SPARK_HOME:-$HOME/.spark}/computer-use/ZCode Computer Use.app`.
- Python, Terminal, `uvx`, a local checkout, or a legacy `ZCode.app` broker must never be shown as the product
  onboarding。
- `zcode-cua` provides the minimal permission snapshot via the namespaced `_meta["zcode.cua/request-access-status-v1"]`,
  adding no MCP tool and putting no broker token, socket token, argv, or config args into UI metadata.
  Consumers only accept authority-verified official `request_access`; plain text parsing cannot trigger onboarding.
- Web/non-macOS ends implement no authorization onboarding, keeping only plain diagnostics or not showing the action at all.
- mobile replayable, cold snapshot/recovery, and SSH/WSL/Docker workspaces receive no live permission
  observation. After authorization completes, the original task is not auto-resumed or replayed.
- The onboarding request the Renderer sends contains only `operationId`, `initialPermission`, and
  `requiredPermissions`; the earlier `prepareAllRequired` / `missingPermissions` inputs are no longer part of the IPC contract.
- Main internally keeps holding the Helper path, signing identity, and `openedPermissions` as signature-verification and session
  coordination facts, but across IPC returns only `success/canceled/sessionId/returnedFromSettings/
restartHelperAfterReturn/error`. The Renderer receives no Helper filesystem path or identity diagnostic fields.
- After returning from system settings and the Helper restart completes successfully, Settings explicitly requests a real screenshot probe exactly once; ordinary polling and
  focus refresh stay read-only throughout.

## Verification

- Unit: desktop main opener, Settings and live request_access reusing the same onboarding, refresh-only after plugin enablement,
  and no side effects from ordinary error/history/mobile/remote.
- Product manual test: open Accessibility/Screen Recording from the Computer Use settings page; after returning from authorization the settings page
  status should refresh; a background task's live request_access shows the confirm dialog first, cancel opens no settings, and confirm handles only freshly missing items.
