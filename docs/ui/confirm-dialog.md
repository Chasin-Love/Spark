# Second-Confirmation Dialog

## Goal

- Provide a globally reusable second-confirmation dialog for `packages/ui`.
- First cover two high-risk actions: deleting a task and removing a project.

## Implementation

- `packages/ui/src/store/confirmDialogStore.ts` uses Zustand to manage the singleton confirmation request, with callers awaiting the result through a Promise.
- `packages/ui/src/ConfirmDialog.tsx` renders the dialog, with layout and button area aligned to the `z-work` confirmation dialog style.
- `packages/ui/src/Root.tsx` mounts `ConfirmDialogHost` at the root, so desktop, web, local and remote all go through the same UI logic.

## Integration points

- `packages/ui/src/TaskList.tsx` shows the confirmation dialog before deleting a task.
- `packages/ui/src/WorkspaceSidebar.tsx` shows the confirmation dialog before removing a project.

## Narrow-window layout for the update confirmation (2026-11-19)

- The update-restart confirmation declares `presentation: "update-confirmation"`, which affects only this request and changes no other confirmation dialogs.
- The standalone update window is 512px wide; the viewport `sm` breakpoint must not turn the desktop action area into full-width vertical buttons.
- The update confirmation title uses `text-ui-base font-medium`, the description uses `text-ui-sm text-foreground-subtle`, and the body wraps naturally.
- Buttons line up horizontally to the right at content width, wrapping naturally when space runs out; they use the shared Button `lg` (32px) size, with the Enter/Esc hint text hidden.
- The surface uses `bg-popover` with no extra transparency compositing; buttons keep the existing primary/secondary button theme tokens.
- Enter confirms, Escape cancels, and the active-task check and post-confirmation update path are unchanged.
- Acceptance covers 512px, 390px and wide windows, Zai Light/Dark, and Chinese and English; also check the default confirmation dialog is unaffected.

Browser acceptance entry: `node --test packages/ui/test/browser/manual-review/pending/update-confirmation.test.mjs`.
Using the real `ConfirmDialogHost`, theme and i18n, 12 groups passed; it checks horizontal buttons, 32px height, 16px side padding,
text hierarchy, the unchanged default dialog and Enter/Escape settlement. Screenshots are in
`packages/desktop/.e2e-artifacts/update-confirmation-browser/`. It does not invoke a real update install and does not represent native window or install-chain acceptance.

## Interaction constraints

- `Esc` cancels, `Enter` confirms.
- Closing a project only removes the sidebar item and does not affect files on disk.
