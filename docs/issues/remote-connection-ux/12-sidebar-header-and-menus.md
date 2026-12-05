# 12 — Sidebar, Session Header, and Menus

Status: done

**Parent spec:** [Remote Connection Interaction and Visual Experience Optimization](./01-remote-connection-ux-optimization.md)

**Blocked by:** [03 — Remote Connection Presentation Model, 5 States, and Glossary](./03-presentation-model-states-and-glossary.md), [06 — Interaction Prototype and Review](./06-interaction-prototype-review.md)

**Behavior to deliver:**

- **Project row**:
  - Switch to a single-line layout: one status icon slot, project name, device name.
  - The status icon has four forms: a single spinner, a crossed-out cloud, a cloud with `!`, a cloud with `✕`.
  - The device name uses the secondary text color and is width-limited; when the device is offline, this slot shows a short status text instead.
  - Remove the ⓘ icon, the duplicate spinner, and the persistent reconnect button; row-end actions only appear on hover or keyboard focus.
- **Detail card**:
  - Opens immediately when the device label is clicked; opens after about 400ms of hover.
  - Shows device, connection, path, status, and reason.
  - Actions offered: connect or disconnect, edit connection, manage in Settings (jumps to the Settings page and locates this device's card).
- **"Project +" menu**: "Open remote project" expands into a device list. Online devices go straight to directory selection; offline devices connect first, then select a directory. The last menu item is "New remote connection...".
- **Session header**: always shows the device name and status icon.
- **Other places**:
  - The project switch menu in the input box shows the device name.
  - The device label on task rows has a consistent style across all views.

Corresponds to the parent spec section "Sidebar, Detail Card, and Session Header".

Scope:

- **Detail card layout fixes**:
  - Dividers span the full card width.
  - Status labels are right-aligned.
  - Does not cover row actions or the time column.
  - Type labels use normal casing.
- **Other fixes**:
  - No tooltip lingers after the project menu closes.
  - The name and path in the session header hover tooltip match the sidebar.
  - Online devices that are connected but have no project open yet also appear in the "Open remote project" list.

**Prototype review conclusions** ([06 review conclusions](./06-interaction-prototype-review.md#comments)): the UI is implemented per the approved prototype, with the following points governed by 06.

- The detail card anchors to the whole row and pops out from the right side of the sidebar, without covering row-end actions.
- The device status label is written as "status · reason phrase", e.g. "Connecting · Auto-resume 2/3", no longer concatenated directly.
- The project row uses the short resume copy "Auto-resume 2/3"; the full sentence only lives in the detail card.
- Connection descriptions use normal casing, e.g. `Docker · …`, no longer outputting `DOCKER`.

Acceptance criteria:

- [x] At the default sidebar width of 264px, the visible width of the project name is clearly larger than the walkthrough baseline, confirmed by screenshot comparison.
- [x] The project row matches the prototype in all 5 states: component tests assert the icon and short status text come from the presentation model, with screenshots attached.
- [x] The detail card's pop-up delay, each action, and the jump-and-locate to the Settings page all have tests; "manage in Settings" is covered by E2E.
- [x] The "Open remote project" menu lists devices, including online devices that are connected but have no project open.
- [x] Both the session header and the project switch menu show the device name, so same-named projects on different devices can be told apart.
- [x] The task row device label style is consistent across all task views.
- [x] Screenshots cover light and dark themes, Chinese and English, and a 900px-wide window.
- [x] Update the navigation spec and sync the E2E case catalog.
- [x] Commit locally after `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, the affected unit tests, and the affected E2E all pass.

## Verification Record (2026-09-29)

- The project row uses a single status icon, a width-limited device name / model short status; details share one 400ms hover/click popover, and edit, device disconnect, original-directory connect, and Settings card locating all reuse existing entries. Session and remote draft headers, the project switch menu, and task labels are synced.
- Passed the spec/requirement dual-axis review. The multi-line preference override, draft header gap, locate-intent duplicate consumption, and focus-takeover timer found in review were all fixed and regressed. A real E2E additionally reproduced and fixed Radix auto-anchor overriding the virtual anchor, ensuring the card stays on the row's right after returning to the project page.
- Side-by-side comparison of the five-state real component with the starting HEAD row component: at 264px, Chinese project-name space online 101→105px, resuming 64→125px, offline 126→154px, needs-attention 116→144px, failed 12→144px; screenshots cover Chinese/English, light/dark, 1400/900px, 8 in total, at `packages/desktop/.e2e-artifacts/rdux12-visual`. The temporary visual entry has been cleaned up, not committed.
- Real SSH E2E `conversation-session-remote-sidebar-menus` passed, run `desktop-e2e-20260928191550395-p40953-3f34da887a24cf8d`. Covers online devices without a project entering a directory, header device name, edit connection, manage-and-locate, disconnect and original-directory reconnect, and no tooltip after menu close; applied Chinese/English, light/dark, 1400/900px online/offline screenshots, 16 in total, and asserts the detail is on the whole row's right. The new cases stay pending, fixture validation passed; synced catalog, coverage matrix, and the server execution queue.
- Final UI targeted regression: 66 items passed; after fixing two old acceptance inconsistencies (remote spec queue registration, draft header static assertions), the related 21 items passed. Phone only ran the existing unit-test regression, no real-device visual verification; the Linux full remote queue was not run.
- `pnpm typecheck`, desktop E2E type check, `pnpm lint` (64 pre-existing warnings, 0 errors), and `pnpm architecture:check --changed` (0 violations) passed.
- The full unit-test run completed (`SPARK_TEST_POOL=forks`, 2 workers): 2,034 files / 18,741 tests passed, 2 files / 14 tests skipped per existing conditions; the two failures were exactly the remote list registration and old draft source assertion mentioned above, both fixed and verified by the 21-item targeted regression. No failures remain. High-concurrency threads on this machine once triggered memory pressure and aborted; the full run was completed with the repo-supported isolated run mode.
