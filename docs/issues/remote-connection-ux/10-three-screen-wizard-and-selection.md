# 10 - Three-screen wizard: skeleton, unified selection screen, and collapsed progress row

Status: done

**Parent spec:** [Remote connection interaction and visual experience optimization](./01-remote-connection-ux-optimization.md)

**Blocked by:**

- [04 - Wizard stop-bleeding and flow controller extraction](./04-wizard-p0-fixes-and-flow-controller.md)
- [06 - Interaction prototype and review](./06-interaction-prototype-review.md)

**Behavior to deliver:**

Per the approved prototype, change the connection wizard to three screens: select → connecting → pick directory.

- **Overall structure**: remove the left step rail, replaced by a lightweight progress hint at the top; the wizard height adapts to content.
- **First screen: a searchable unified list**, containing:
  - saved devices, each with its recent directories;
  - Hosts from `~/.ssh/config`;
  - detected WSL distros, only on Windows;
  - running Docker containers, only when Docker is available.

  At the bottom of the list are "new SSH connection" and the manual-input entries for WSL and Docker. Clicking any item starts connecting directly. An offline device's recent directory is also clickable, with the effect of "connect and open".

- **Collapse**: after collapsing the wizard, a progress row shows at the top of the sidebar project area, clickable to restore the wizard; a failed connection result is kept until the user views it.
- **Close**: closing the wizard cancels the connection and clears the draft; input history is kept.

Corresponds to the overall structure, first screen, form, collapse, and close parts of the parent spec's "connection wizard (three screens)" section.

Scope:

- **Form**:
  - Field-level validation: the port must be numeric, and host and username are auto-trimmed.
  - Enter submits, and focus follows when switching screens.
- **Defects fixed along the way**:
  - The alias hint only appears when an alias is actually selected, and never repeats.
  - Docker's dropdown selection and manual input are mutually exclusive, each with its own label; "Docker unavailable" and "no running containers" are two separate notices.
  - WSL is not shown on macOS.
  - Production builds do not show the dev-mode notice.
  - First-time users being marked "step 1 done", and step 2 flashing briefly when there are known connections.
- **State owner**: the connecting state has exactly one owner, the wizard session; the sidebar progress row only reads that state and stores no second copy.

**Prototype review conclusions** ([06 review conclusions](./06-interaction-prototype-review.md#comments)): the interface follows the approved prototype, and the following points defer to 06.

- The collapsed sidebar progress row becomes a two-line small card: line one is "connecting <device name>..." and a percentage, line two is the current stage, with a progress bar below; after failure it stays as a danger-colored card with the reason, clickable to view. This differs from the parent spec's single-line writing, and this ticket governs.
- The grouping, layout, and footer of the selection screen and the new SSH form follow the prototype.

Acceptance criteria:

- [x] **Effort of a first SSH connection**: starting from a config Host, through entering the password, install confirmation, and picking a directory, about 4-5 clicks and 1 input in total. E2E records the actual click count.
- [x] **First-screen list**: list sources, search, and click-to-connect all work per spec, with wizard test coverage; clicking an offline device's recent directory connects and opens that directory, with E2E coverage.
- [x] **Form and defect fixes**: form validation, Enter submit, focus movement, and the Docker, WSL, macOS, and dev-notice fixes all have test coverage.
- [x] **Collapse and close**: after collapsing, the sidebar shows the progress row and failed results persist; after closing, the draft is cleared. Test and E2E coverage.
- [x] **Single owner**: the sidebar progress row only reads the wizard session state, with no second copy.
- [x] **Visual check**: the interface matches the prototype screenshots; additional screenshots in light, dark, and 900px window.
- [x] **Spec updates**: update the UX spec and navigation spec, and sync the E2E case catalog.
- [x] **Pre-commit checks**: `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, affected unit tests, and affected SSH E2E all pass before committing locally.


## Comments

### Implementation and acceptance (2026-09-29)

- Three-screen top progress, unified search list, SSH form layout, and Docker/WSL manual entries are implemented; offline recent directories connect and open via the original path. The config, connecting, and directory screens can all be collapsed and restored; directory requests are revoked on unload, and closing or switching targets clears the draft. The sidebar only registers a DOM container, and the card is rendered directly by the single wizard session.
- 54 wizard DOM regression tests pass; covering WSL external preference, alias retention after config read failure, late directory responses, close clearing, background success finishing, and existing connection intent. Edit-connection and SSH helper regressions synced.
- RDUX-10-01 through 04 real SSH E2E pass: `desktop-e2e-20260928160405047-p51001-d93013e144937095`. config Host first install to opening a directory measured **5 button clicks, 1 password input**; offline recent directory, collapsed failure retention, view, and close draft all have assertions. 16 light/dark x 1440/900px screenshots in total (selection screen, saved devices, new SSH, failure card), checked against the 06 prototype; the screenshots are kept in that run's local artifact directory.
- SSH CONN-01/02, CONN-03 pass: the corresponding two specs of `desktop-e2e-20260928160027687-p49292-629542e903aac76c`; CONN-06/07 pass: the above `desktop-e2e-20260928160405047-p51001-d93013e144937095`. The new cases remain Pending, not manually promoted or admitted to CI.
- Standards / Spec two-axis re-review has no unresolved findings.
- The extra global case coverage audit still reports the original D19/I74/I75 reference and statistics and generation-doc drift; re-checking the catalog/matrix at the implementation start point `bcc1ae5fc885d451975d59925cbb3f6e75195801` gives the same errors. This round's new fixture contract check passes, and these existing doc problems are not expanded into.

- Final verification: `pnpm typecheck`, `pnpm lint` (64 existing warnings, 0 errors), `pnpm architecture:check --changed`, desktop `typecheck:e2e`, and the new fixture check pass. Final unit tests fully collected 2,035 files and 18,726 tests, **18,712 passing, 14 pre-existing skips**; two kinds of native/child-process loading checks timed out in the earlier concurrent run, their independent serial re-check passed 4/4, and the final full run also passed. Mobile `/remote` interaction is unchanged, its existing unit tests ride along with the full regression, and the mobile relay E2E was not rerun.
