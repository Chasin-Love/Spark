# 05 - Settings page safeguards, connection editing, and scope labeling

Status: done

**Parent spec:** [远程连接交互与视觉体验优化](./01-remote-connection-ux-optimization.md) (Remote connection interaction and visual experience optimization)

**Blocked by:** nothing; can start immediately.

**Behavior to deliver:**

- **Safer dangerous operations**:
  - Destructive confirmation dialogs focus "Cancel" by default; pressing Enter does not trigger confirmation.
  - The remove-device confirmation dialog states which open projects will be disconnected, with consistent wording in the title and buttons.
  - Disconnecting a device pops no confirmation dialog, but explains that "remote tasks will keep running".
- **Clearer operation feedback**:
  - A button cannot be clicked again while executing.
  - No empty state shows before loading finishes; the empty state offers a "New connection" button.
  - A toggle rolls back when saving fails.
  - The "last online" time is accurate.
  - "Show in sidebar" exits settings and activates that device's already-open task workspace; it does not require the sidebar to expand, scroll, or autofocus.
  - "Reinstall and connect" carries this device's information.
  - The same error never shows twice.
- **Editing a connection**:
  - The edit dialog's fields and controls match the creation form.
  - The connection name and device name are edited separately.
  - Saving shows a loading state, failures show the real reason, and the copy honestly says "takes effect on the next connection".
- **Scope labeling**: the device name is kept only in the scope menu; settings sections and edit forms uniformly remove the "currently editing" hint row.

This corresponds to the parent spec's "Settings page 'Remote devices'" section (feedback and states, confirmation dialogs, scope labeling), plus the edit-connection dialog part of the "Connection wizard" section.

Scope:

- **App-wide change**: the destructive confirmation dialog's default focus and Enter behavior apply to every destructive confirmation dialog in the app.
- **Scope labeling coverage**:
  - Regular, plugin, MCP, skill, command, hook, and subagent sections all show no standalone machine hint row.
  - Docker workspaces are covered too.
  - Applies to desktop and mobile, light and dark themes, Chinese and English, consistently across lists and edit forms.
  - The scope menu writes out the device name, and remote workspaces no longer use the monitor icon.
- **Scope rules unchanged**: each section's "which machine to follow" ownership rule is not changed this time.
- **Edit-connection fields**: include host, auth-method segmented buttons, alias, resource download method, and private key file selection.

Acceptance criteria:

- [x] **Destructive confirmation dialog**: default focus on "Cancel", Enter does not trigger confirmation. Requires confirmation-dialog test coverage and regression of the app's other destructive confirmation dialogs.
- [x] **Remove and disconnect**: the remove-device dialog lists the projects that will be disconnected, with consistent wording; disconnecting pops no dialog and uses an inline note instead.
- [x] **Button and state feedback**: an executing button shows busy and cannot be re-clicked; loading and empty states are clearly distinguished; a toggle rolls back with a notice when saving fails. Requires settings-panel component test coverage.
- [x] **Back and reinstall**: "Show in sidebar" exits settings and activates the device's already-open task workspace, independent of device online state, without requiring the sidebar to expand, scroll, or autofocus; "Reinstall and connect" prefills this device's information; the "last online" time is accurate.
- [x] **Edit dialog**: fields match the creation form; changing the connection name does not change the device name; saving shows a loading state, failures show the real reason.
- [x] **Scope labeling**: sections and forms show no "currently editing" hint row, and the scope menu keeps the device name. Component and E2E assertions are synced to this behavior.
- [x] **Spec updated**: the settings-page and edit-connection paragraphs of the UX spec are updated to the latest behavior; the settings-page E2E cases are synced.
- [x] **Required checks**: `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, affected unit tests, and affected E2E all pass, then commit locally.
