# Confirm Dialog Primary Button Spec

## Background

Confirmation dialogs protect the action a user is about to take. Previously different businesses rendered the confirm button as primary, warning or destructive, so the same "confirm and continue" button changed color from dialog to dialog.

## Spec

- Confirmation dialog confirm buttons uniformly use the primary button style.
- Cancel buttons keep the secondary button style, keeping the action hierarchy clear.
- Risk semantics such as delete, stop, leave or refresh-expired-link are expressed through the title, description and button copy, not through confirm button color.
- `ConfirmDialogRequest` offers no button color or variant config; callers must not override the confirm button style through the dialog request.
- Confirmation dialogs using a standalone `AlertDialogAction` should also keep the confirm button primary, unless a later design spec explicitly introduces a new confirm button semantic level.

## Current impact

- The confirm button of the global `ConfirmDialogHost`.
- Standalone `AlertDialogAction` used by business-owned confirmation dialogs.
