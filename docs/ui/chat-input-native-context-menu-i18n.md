# Desktop input box context menu internationalization Spec

## Background

The desktop input box context menu is popped up dynamically by the Electron main process listening for the `context-menu` event. The menu items currently only set the Electron `role`, not a `label`, so the copy is decided by the Electron/OS default language and may not match Spark's current app language.

## Goals

- The context menu of editable text inputs on desktop (撤销 undo, 重做 redo, 剪切 cut, 复制 copy, 粘贴 paste, 删除 delete, 全选 select all) uses copy from the current app locale.
- Keep the Electron `role` and `editFlags`, without changing native edit behavior or disabled states.
- After the app switches language, the next context menu opened uses the new language immediately, without restarting the window.

## Non-goals and boundaries

- Do not change the browser-native context menu on phone Web/remote Web; that menu is controlled by the browser and the app cannot inject app copy into it.
- Do not rebuild the input context menu as a React/DOM custom menu.
- Do not change other context menus for selected text, the built-in browser or the terminal.

## Implementation constraints

- Menu labels reuse the desktop menu locale table in `packages/shared/src/desktopMenu.ts`.
- The context menu reads the latest app language through a locale getter at creation time, instead of freezing the language at window creation.
- `Delete` gets its own desktop menu message id, ensuring every action in the context menu has both Chinese and English copy.

## Acceptance criteria

1. Under `zh-CN` the edit input context menu shows: 撤销、重做、剪切、复制、粘贴、删除、全选.
2. Under `en-US` it shows: Undo, Redo, Cut, Copy, Paste, Delete, Select all.
3. Each menu item's `role` and `enabled` state keep the existing `ContextMenuParams.editFlags` results.
4. The locale getter is read when the menu pops up, so switching language does not require rebuilding the BrowserWindow.
