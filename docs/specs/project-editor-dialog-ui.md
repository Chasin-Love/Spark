# Create project dialog layout

Status: implemented, 2026-10-15. The layout was confirmed through a prototype (variant B chosen; the prototype stays on the `prototype/project-editor-dialog` branch, not merged).

## 1. Scope

| Item     | Content                                                                                                                                  |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Components | `ProjectEditor` (create / edit project form), `RemoteProjectList` embedded page (add an existing project)                            |
| Change layer | display only; the connection flow, save chain, state machine, props contract, folder trust confirmation, and folder browser are unchanged |
| Covered entries | the sidebar project plus button and chat "Create project on this device"; Desktop, Web, and phone share the same component with no separate phone layout |
| Status source | the device status dot only comes from `resolveRemoteConnectionPresentation`; the component never picks colors itself |
| Related specs | [Confirm trusted folder before creation](project-creation-folder-confirmation.md), [Remote device status display](../architecture/remote-device-connection-ux-spec.md) |

## 2. Form layout

Fields top to bottom: **project name → device → source folder** (adjusted 2026-10-16). The device selector and the existing-project entry below it form one group, placed after the name and before the source folder; keyboard focus order matches the field order.

```
┌ Create project ───────────────────────┐
│ Project name                            │
│ [ New project                        ]  │
│ Device                                  │
│ [🖥/🗄 name                 ● status ▾] │
│ Already have projects on this device? Add to sidebar > │  ← only shown when a remote device is selected
│ Source folder                           │
│ ┌┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┐  │
│ ┆   (📁+)  Choose folder / subtext    ┆  │  ← dashed empty state with zero folders
│ └┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┘  │
│                         [Cancel] [Create] │
└─────────────────────────────────────────┘
```

- All three field labels use `text-ui-sm font-medium`. The name is a standard Input with no prefix icon; the placeholder is the default name saved, "New project".
- With a chat-confirmed folder (`fixedFolder`), the device selector is hidden, the device name stays as read-only text under the name, and the folder row still shows the full path.

## 3. Device selection

- Keep the Select dropdown. The trigger and every option are "icon + name + status": `Monitor` for this computer, `Server` for remote devices. SSH / WSL / Docker are not distinguished.
- The status shows on the right, drawing the dot from `resolveRemoteConnectionPresentation({ state })`'s `dot`; while connecting, a spinner replaces the dot.
- Online shows only the dot, with text for screen readers only; the other 4 states show both the dot and short text (`project.deviceStatus.*`).
- Overlong names truncate; the status and selected checkmark stay visible.
- "Add remote device..." sits at the end, preceded by a `Plus` icon and separated from the device list by a divider.

## 4. Add existing project entry

- Position: directly under the device selector, shown only when a remote device is selected and `onBrowseExisting` is provided.
- Form: one `text-ui-sm` line of explanation "Already have projects on this device?", followed by an underlined `text-brand` link button "Add to sidebar >". The question explains the purpose; the link is the only clickable area.
- Behavior unchanged: clicking calls `onBrowseExisting`; when the device is offline it connects first, then opens the list; the device status never disables this entry.
- After returning, focus goes back to this link.

## 5. Source folder

- Zero folders: a dashed-border card, round-base `FolderPlus` icon, main text "Choose folder", subtext "Spark can read and edit these folders".
- Remote device offline: the main text becomes "Connect and choose folder", and the subtext shows "Device is currently {status}; clicking connects first".
- With folders: keep one bordered list; a local project's last row is "Add folder". The "Set as primary" for non-primary folders is a small ghost button, always visible on phone too, not hover-only.

## 6. Existing project list page (embedded)

- The back button sits left of the title: an `ArrowLeft` icon button with aria-label "Back to new project";，`data-testid="remote-project-back"` is unchanged.
- The old "Back to new project" button at the bottom of the list is removed.
- The standalone dialog form (non-embedded) is unchanged.

## 7. Verification

- UI unit tests: `packages/ui/test/projectEditorLayout.test.ts` covers field order, the dot and text of all 5 states, the existing-project hint row, empty-state copy, and the back button's position and focus.
- E2E: affected selectors in `project-device-selection`, `existing-remote-project`, `virtual-project-mobile`, and `background-connection` were updated in sync. On 2026-10-15, 3 desktop cases passed in the local SSH container; the phone cases were not run.
- Visual: dark and light themes, Chinese and English, 1440 / 480 window widths, taken from desktop E2E screenshots.
- 2026-10-16 field swap: layout unit tests 6/6 passed; the real `ProjectEditor` mounted in a browser passed 8 groups across 390 / 1200px, Zai Light / Dark, and Chinese/English, checking local and remote layouts, the existing-project entry moving with the device, Tab order, and name preservation. Screenshots and geometry data are in `packages/desktop/.e2e-artifacts/project-editor-order/`; the desktop SSH and phone remote-control E2E assertions were synced,the full chain was not rerun this round.
