# 13 — Settings device cards, unfinished connections, and update prompts

Status: done

**Parent spec:** [远程连接交互与视觉体验优化 (remote connection interaction and visual experience optimization)](./01-remote-connection-ux-optimization.md)

**Blocked by:** [03 — 远程连接展示模型、5 种状态与术语 (remote connection presentation model, 5 states, and glossary)](./03-presentation-model-states-and-glossary.md), [06 — 交互原型与评审 (interaction prototype and review)](./06-interaction-prototype-review.md)

**Behavior to deliver:**

- **Device cards**:
  - Row one: connection-type icon, device name, status, primary action, plus "Edit" and "More". The presentation model decides the primary action.
  - Row two: connection description. The connection type's color appears only here.
  - Row three: up to 3 project names, click to open; the overflow shows "+N".
  - The "More" menu holds device info (version, hostname, system user, device ID), copy device ID, and remove device.
- **Other connections**:
  - Mark which one is in use and which is the default, with the ability to change the default.
  - Action buttons are always visible, no hover required; they wrap automatically on narrow screens.
  - Remove the card-in-card double border.
- **Unfinished connections**: connections that never connected successfully no longer show as device cards; they move into "Unfinished connections" at the bottom of the page. That section is collapsed by default and supports retry, delete, and one-click cleanup.
- **Update prompts**:
  - Optional updates show no toast, only a dot on "Remote devices" in settings navigation plus a neutral banner on the device card.
  - Deduplicated by "device + target version" and persisted. Reconnects, network flaps, or app restarts never prompt again.
  - "Later" lasts only for the current run.
  - When the user starts an update, show the update stage and progress. A toast pops on success; the failure toast carries "View details".
  - Before a forced update, list the running tasks.
- **Migration report**: truncated paths show the full content on hover.

This corresponds to the device cards, other connections, and unfinished connections parts of the parent spec's "Settings > Remote devices" section, plus the "update prompts" section. The update direction when the local version is too old is owned by [03](./03-presentation-model-states-and-glossary.md); operation safeguards and scope labeling are owned by [05](./05-settings-safeguards-edit-and-scope.md).

**Prototype review conclusions** ([06 review conclusions](./06-interaction-prototype-review.md#comments)): the UI implements the review-approved prototype, and the following points defer to 06.

- Primary actions on device cards uniformly use outlined buttons; urgency is expressed by the status label and in-card banner; "New connection" is the only solid primary button on the settings page.
- Required update: status label + warning-colored banner explaining the version and impact + "Update remote" at the card's top right, with no repeated button inside the banner. Optional update: neutral banner with "Later / Update".
- Other connections: the card's second row marks "Current · Default"; the expanded area lists only the remaining connections, with "Set default / Delete" always visible.
- Device status labels read "status · reason phrase"; connection descriptions use normal casing like `Docker · …`.

Acceptance criteria:

- [x] Device card layout matches the prototype, with component tests and attached screenshots.
- [x] After a connection attempt on an unoccupied port, the failed attempt does not appear in the settings page device card list; it only appears in "Unfinished connections", with E2E coverage.
- [x] After simulated reconnects and restarts, update-prompt dedup still holds; "Later" lasts only for the current run; optional updates show no toast. All covered by update-prompt tests.
- [x] The forced-update confirmation lists the running tasks.
- [x] Screenshots in light theme, dark theme, and narrow width are provided.
- [x] The UX spec is updated and the E2E case catalog is synced.
- [x] Committed locally after `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, the affected unit tests, and the affected E2E all passed.

## Verification record (2026-09-29)

- Baseline `1bc73f709887b4882978f55de3d9177d57a9192d`, worktree initially clean; not pushed. Device cards, current/default connections, unfinished connections, update preferences/feedback, running-task confirmation, and path tooltips are all implemented; project opening reuses the explicit profile + directory connection intent and does not require an existing attachment.
- The Standards and Spec reviews found and fixed: set-default on the current connection, unfinished-connection logging, no-attachment project opening / dual-intent coverage, and detail navigation of the update-failure toast after panel unmount. Re-review found no remaining issues.
- `pnpm typecheck`, `pnpm lint` (64 pre-existing warnings, 0 errors), `pnpm architecture:check --changed`, desktop E2E type check, fixture validation, and diff check all passed.
- Affected tests: based on the baseline with uncommitted and new-file previews, 559 test files were found. Automatic resolution reported incomplete on the existing `.mp3` and `.html?url` asset edges; both files exist and were untouched, manually confirmed as static asset leaves, so the explicit output test list was run via `test:unit:affected --files-manifest` without falling back to the full suite. In that round, 555 of 556 Vitest files passed and one file failed on two old layout assertions; 17 checks in 3 other Node files passed. The old assertions were updated for the three-row layout and project-identity dedup was added; in the end all 130 affected regressions across the 8 files changed here and in the review fixes passed. The manifest and logs are kept in the artifacts below; full-suite verification is not claimed.
- Real macOS Electron → standalone Linux SSH container: the new RDUX-13 case passed, covering device info, click-to-restore a project after disconnect, unoccupied-port failure landing only in the default-collapsed section, and devices kept after confirmed cleanup. The earlier first-install timeout and test wait/selector issues were located and fixed; the final passing run: `desktop-e2e-20260928211106956-p24417-7952ff47932db52d`.
- The existing RDUX-05 settings-safeguard case passed on the final product build, run: `desktop-e2e-20260928210923472-p23086-df79c48fd72ebf81`; the new case in that joint run once failed from a missing test-constant import and was covered by the separate final regression above.
- Screenshots: `packages/desktop/.e2e-artifacts/desktop-e2e-20260928211106956-p24417-7952ff47932db52d/device-cards-{light,dark}-{1440,900,480}.png`, checked for theme and narrow-width layout; 480px is a desktop window, not a physical phone. Phone device-management gating and continuous/replayable code were untouched, the related existing unit tests passed within the affected manifest, and no real-phone or Windows/WSL verification was done. New cases stay pending, not auto-promoted by human review.
