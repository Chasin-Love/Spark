# UI Component testid Audit Report

> **Status: historical audit snapshot of 2026-03-31.** Components in the table such as `ChatView`, `ChatMessage` and `ChatInputToolbar`
> have been replaced by the V4 conversation UI; this doc no longer represents the current gap list. Current E2E locating must follow
> `packages/shared/src/test-ids.ts`, the V4 components and the current E2E.

> Audit date: 2026-03-31
> Audit scope: `packages/ui/src/**/*.tsx`, excluding `components/ui/`
> Single source of testids: `packages/shared/src/test-ids.ts`

## Conventions

- Every React-level component (corresponding to one user-visible functional area) should have one root container testid
- Dynamic list items are joined with `testId(BASE, suffix)`, e.g. `testId(TID_TASK_ITEM, taskId)`
- testid constants are declared uniformly in `test-ids.ts`; components do not hardcode strings
- E2E tests and DOM locating all look up via the `data-testid` attribute

---

## Audit Results

### Components Missing a testid

| Component file | Missing testid | Notes |
|---------|--------------|------|
| `SettingsPage.tsx` | `TID_SETTINGS_BACK_BUTTON` | `test-ids.ts` already defines it, but the component did not add the back button's testid |
| `PermissionDialog.tsx` | container testid | The permission confirmation dialog as a whole has no testid, so E2E cannot locate it |
| `ChatPlan.tsx` | container testid | The plan display panel has no testid |
| `ChatErrorBanner.tsx` | container testid | The error banner has no testid |
| `ChatInputToolbar.tsx` | container testid | The bottom config toolbar (model/mode/thought selectors) has no testid |
| `DebugInfoBar.tsx` | container testid | The debug info bar has no testid |
| `NewTaskButtonGroup.tsx` | dropdown trigger button testid | The dropdown arrow button for switching provider has no testid; only the main button has `TID_TASK_NEW_BUTTON` |
| `WorkspaceSidebar.tsx` | empty-state testid | The empty-state hint div has no testid |

### testids Defined but Actually Unused

| Constant | Problem |
|--------|------|
| `TID_PREVIEW_PREV_BUTTON` | `PreviewPane` uses auto-scroll loading and has no explicit "previous segment" button, so the testid definition is redundant |
| `TID_PREVIEW_NEXT_BUTTON` | Same as above |
| `TID_WORKSPACE_PATH` | Not used in any component |
| `TID_LOCALE_TOGGLE` | `LocaleSwitcher.tsx` does not use this testid |

---

## Well-Covered Components (for reference)

| Component | testid coverage |
|------|--------------|
| `WelcomeScreen.tsx` | Complete: form, username, password, button, error |
| `Terminal.tsx` | Complete: container, close button |
| `SSHDialog.tsx` | Complete: trigger button, dialog container, all inputs, confirm/cancel |
| `FileTree.tsx` | Complete: root container, each item (dynamic suffix) |
| `EmbeddedBrowserPane.tsx` | Complete: container, address bar, forward/back/refresh/debug, webview |
| `PreviewPane.tsx` | Partial: has container and close button, but PREV/NEXT are defined and not implemented |
| `TaskList.tsx` | Complete: container, each item, delete button, empty state, settings button |
| `NewTaskButtonGroup.tsx` | Partial: the main button has a testid, the dropdown trigger does not |
| `ChatView.tsx` | Complete: container, message list, empty state, input box, attachment button, send/stop, loading |
| `ChatMessage.tsx` | Partial: only the "View code" button inside tool calls; the message bubble itself has no testid |
| `App.tsx` | Complete: header, sidebar, tabs, workspace header, Spark status badge |
| `WorkspaceSidebar.tsx` | Partial: main container, workspace list/item/close, open button, but the empty state lacks a testid |
| `SettingsPage.tsx` | Partial: the page container has one, the back button lacks one |

---

## Suggested Fix Priority

**P0 (E2E flows depend on it heavily)**
- `PermissionDialog` container testid — the permission flow cannot be tested automatically
- `ChatErrorBanner` container testid — error scenarios cannot be asserted, nor can the acceptance criterion "a positive conversation case must by default not show `ChatViewErrorBanner`" be enforced mechanically

**P1 (functional-area locating)**
- `ChatInputToolbar` — covers the model/mode selectors
- `ChatPlan` — the plan step panel
- `DebugInfoBar` — the debug info bar
- `NewTaskButtonGroup` dropdown trigger

**P2 (cleanup of redundancy)**
- Delete `TID_PREVIEW_PREV_BUTTON`, `TID_PREVIEW_NEXT_BUTTON` (or really implement the page-flip buttons)
- Delete `TID_WORKSPACE_PATH` (no corresponding UI)
- Add `TID_LOCALE_TOGGLE` in `LocaleSwitcher.tsx`, or delete it from `test-ids.ts`

---

## Fix Step Template

1. Add the new constant in `test-ids.ts` (with a Chinese comment):
   ```ts
   /** PermissionDialog 权限确认容器 */
   export const TID_PERMISSION_DIALOG = "permission-dialog";
   ```

2. Add `data-testid` on the component root element:
   ```tsx
   import { TID_PERMISSION_DIALOG } from "@spark/shared/test-ids";
   
   <Confirmation data-testid={TID_PERMISSION_DIALOG} ...>
   ```

3. If the component does not support the `data-testid` prop (such as ai-elements components), wrap it in a `<div>`:
   ```tsx
   <div data-testid={TID_CHAT_PLAN}>
     <Plan ...>
   ```
