# 14 - Visual polish and accessibility

Status: done

**Parent spec:** [Remote connection interaction and visual experience optimization](./01-remote-connection-ux-optimization.md)

**Blocked by:**

- [11 - Connecting screen and directory-picker screen rework](./11-connecting-and-directory-screens.md)
- [12 - Sidebar, session header, and menus](./12-sidebar-header-and-menus.md)
- [13 - Settings page device cards, unfinished connections, and update prompts](./13-settings-device-cards-and-updates.md)

**Behavior to deliver:**

After the main interface rework, do a unified final pass over the remote UI covering dark theme, design-spec compliance, text details, keyboard, and screen reader, ensuring these users all get a smooth experience.

- **Dark theme contrast**: status labels, sidebar, and settings navigation text have enough contrast against their backgrounds to be readable.
- **Design-spec violation cleanup**:
  - font sizes outside the type scale;
  - hardcoded colors and arbitrary-value colors;
  - icon sizes and corner radii outside the spec.
- **Text details**:
  - unified font for input placeholders;
  - description text not truncated;
  - no Chinese paragraph ends with a lone character on its last line.
- **Keyboard operation**:
  - every operation in the wizard, sidebar project rows, and settings cards can be done with the keyboard alone;
  - focus movement is sensible.
- **Screen reader**:
  - selectable controls announce their selected state;
  - labels are correctly associated with their controls;
  - connection status is announced;
  - the dialog close button's accessible name is localized.
- **Other details**:
  - password fields can toggle show/hide;
  - the private-key picker button switches to a file icon;
  - the project drag preview keeps the device label.

Corresponds to the "design system" section of the parent spec, plus the remaining low-priority items on the defect-fix list.

Scope:

- **Old code cleanup**: old device-grouping code and comment blocks with no production references: first confirm against the main spec's old-main-chain deletion list that they can go, then clean them up.

Acceptance criteria:

- [x] **Screenshot review**: covering all combinations of light and dark themes, Chinese and English, sidebar 264px and window 900px, with all contrast issues fixed.
- [x] **Automated tests**: extend the remote UI token-compliance tests and semantic-surface contrast tests to cover this ticket's interfaces, all passing.
- [x] **Keyboard walkthrough**: the full flows of the wizard, sidebar project rows, and settings cards can be done keyboard-only, with the walkthrough results recorded.
- [x] **Screen reader tests**: selected state, label association, and connection status accessible names all have test coverage.
- [x] **Pre-commit checks**: `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, affected unit tests, and affected E2E all pass before committing locally.


## Comments

2026-09-29 implementation and acceptance:

- Start point `44ac7aeedd23924b4c4aa214117c5e92c22b353e`, with a clean worktree at start. Introduced remote helper-text tokens, filled in labels, status descriptions, password show/hide, history candidates, and Docker list keyboard operation; drag keeps the device name; deleted the old device-grouping components and helper functions with no production references, keeping stable identity and legacy alias resolution.
- `pnpm typecheck`, `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm lint`, `pnpm architecture:check --changed` pass. Lint is 65 existing warnings, 0 errors; architecture 0 violations.
- Affected unit tests cover 373 files, 3,892 items. The final batch passes 372 files; the remaining project-row tests split assertions between the visible short label and the new screen-reader description, then all 10 targeted reruns pass. The full unit suite was not run. Includes existing mobile Web layout, remote-control task, and relay recovery unit tests.
- The start-point scope selector reported incompleteness over two unchanged static asset imports (mp3 / html?url) and the deleted old group header; the tests it identified plus the new history keyboard tests and sidebar section tests were written as an explicit manifest and run via `pnpm test:unit:affected --files-manifest`. The old group header and grouping functions were confirmed to have no production callers via unscoped dep:refs and a whole-repo reference search; the identity helper keeps its regression.
- Real SSH E2E `conversation-session-remote-accessibility.test.ts` passes: new-target install, password show/hide, download toggle, directory input, project enter, details/more menus, settings-card disconnect and connect, choose-later, history candidate backfill, and close all done by keyboard; device labels were additionally verified with pointer drag. Test credentials are injected by the fixture.
- Screenshots reviewed: 8 each of the picker screen, forms, install confirmation, directory screen, sidebar details, and settings cards, 48 total, covering light/dark x zh/en x 1400/900px; every screenshot asserts the 264px sidebar. The status surfaces' 96 combinations and the helper text and type labels pass the 4.5:1 contrast gate on all four themes.
- Local evidence: `packages/desktop/.e2e-artifacts/rdux14-accessibility/`, containing `summary.json`, six `*-matrix.jpg`, the originals, `drag-device.png`, the test manifest, and check logs. Screen reader was verified through DOM accessible name/description/selected-state tests, without running native VoiceOver/NVDA; WSL/Docker controls went through component tests, and the real-machine chain used SSH.
- code-review two-axis re-check: Standards has no remaining findings; the Spec axis's history-keyboard and password show/hide omissions were fixed and re-checked. The new E2E stays in manual-review/pending, not yet manually promoted or added to Docker CI.
