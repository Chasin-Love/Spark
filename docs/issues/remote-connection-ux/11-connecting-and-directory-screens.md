# 11 — Connecting Screen and Directory-Picker Screen Rework

Status: done

**Parent spec:** [Remote Connection Interaction and Visual Experience Optimization](./01-remote-connection-ux-optimization.md)

**Blocked by:**

- [03 — Remote Connection Presentation Model, 5 States and Glossary](./03-presentation-model-states-and-glossary.md): error-category presentation depends on it.
- [10 — Three-Screen Wizard: Skeleton, Unified Selection Screen and Collapsed Progress Row](./10-three-screen-wizard-and-selection.md)

**Behavior to deliver:**

**Connecting screen**

- **Header and stage list**:
  - The header shows the device name and the connection-method label.
  - The stage list is generated per connection method; the current stage is bold and shows elapsed time.
  - Upload and download stages show a progress bar and speed.
- **Cases needing user confirmation** are all confirmed inline in the list, with no extra dialog:
  - Installing a new component: show the real version, install location and disk usage.
  - Device reinstalled: after confirmation, use it as a new device.
  - Tasks still running during a forced update: list those tasks.
- **Logs and errors**:
  - Logs are collapsed by default and auto-expand on failure.
  - Errors are presented by the 03 categories: title, cause, fix action, and copyable details.
- **Footer and removals**:
  - Footer left is 「在后台继续」 (Continue in Background), right is 「取消连接」 (Cancel Connection).
  - Remove the link diagram and the device short ID.

**Directory-picker screen**

- **Path and navigation**:
  - Show the full path.
  - Clicking a chip in 「最近」 (Recent) or 「远端记录」 (Remote History) makes the directory browser jump there in sync.
- **Errors and choose-later**:
  - When a directory cannot be opened, use friendly copy.
  - Keep the 「稍后选择」 (Choose Later) added in [08](./08-disconnect-experience-and-in-place-reconnect.md).
- **Boundary note**: 「本地离线，任务照常运行」 (Local offline, tasks keep running) becomes a dismissible one-line notice on the page, shown only once.
- **Status bar and rename**:
  - The status bar no longer repeats the device name.
  - Renaming the device gives save feedback.

Corresponds to the second screen, third screen and connecting-screen layout in the "Connection wizard (three screens)" section of the parent spec.

Scope:

- **Defects fixed along the way**:
  - The install confirmation showed a fake version and a hardcoded location.
  - The first item of the stage list was clipped.
  - A placeholder appeared in the success banner.
  - Renaming the device gave no feedback.
  - The boundary note interrupted the connection as a modal.
- **Download progress**: follow the existing progress events.

**Prototype review conclusions** ([06 review conclusions](./06-interaction-prototype-review.md#comments)): the interface is implemented per the approved prototype, and the following points follow 06.

- On auth failure, re-enter the password or key passphrase in place on this screen, sharing the same interaction as 「需要密码」 (Password Required); only when the username or private-key file must change does it go back to the form. The error-category table of the UX spec is in sync.
- Stage names: 「确认连接」 (Confirm Connection) becomes 「识别设备」 (Identify Device); the 「连接就绪」 (Connection Ready) stage is removed, and success goes straight to the directory-picker screen or opens the project by intent.
- The secondary action copy for a deploy failure is 「改用设备直接下载」 (Download Directly from the Device Instead). The UX spec is in sync.
- The stage list of the connecting screen, the embedded wait points and error blocks, the log-collapse rules, and the layout of the directory-picker screen are implemented per the prototype.

Acceptance criteria:

- [x] Every element of the connecting screen has wizard test coverage; the E2E asserts the install confirmation shows the real version and install location.
- [x] Upload and download stages show a progress bar and speed.
- [x] Auth failure, connection rejection and deploy-stage failure all show the error and the corresponding fix action; the first two have E2E coverage.
- [x] The full path, chip jump, directory error copy and 「稍后选择」 (Choose Later) of the directory-picker screen all have test coverage.
- [x] The boundary note no longer interrupts the connection as a modal, with E2E coverage.
- [x] Compared against the prototype; screenshots taken in light and dark themes and at a 900px window.
- [x] UX spec updated, and the E2E case catalog synced.
- [x] Committed locally after `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, the affected unit tests and the affected SSH E2E all passed.


## Comments

### Implementation and Verification (2026-09-29)

- Unified password/key-passphrase, install preview, device-reinstall confirmation and running-task forced-update confirmation within the connection stage; cancel, collapse and the original directory intent are kept. Stage elapsed time covers normal second-crossing and midnight; upload/download include speed, size and ETA, and logs keep merging progress. A real SSH Chinese auth error, though wrapped by preflight, still correctly returns to the in-stage credential input.
- Directory chips navigate in sync and discard late requests; during loading/error, an unconfirmed directory cannot be opened; the full path, friendly errors, choose-later, name save/failure feedback and the one-time non-blocking notice all landed. The directory status bar does not repeat the device name.
- The technical findings of the Standards and Spec dual-axis review were fixed and re-reviewed. **The user confirmed the scope extension on 2026-09-29**: the read-only install preview and running-task list in the management snapshot, plus `running-tasks --json`, are allowed. The parent spec is in sync; the persisted status format, task owner, identity isolation and continuous/replayable are unchanged.
- `pnpm typecheck`, `pnpm lint` (64 pre-existing warnings, 0 errors), `pnpm architecture:check --changed`, desktop `typecheck:e2e` and the three-screen fixture check passed. The final affected regression: 32 files, 356 tests passed; then the Chinese auth/waiting-icon/status-bar regression: 67 tests passed.
- The full unit-test suite required by implement was run: 18,718 passed, 14 skipped, 5 failed. 1 was a terminology assertion superseded by the 06 「识别设备」 (Identify Device) decision, updated and re-verified; the rest are 1 `desktopResourceTelemetry`, 2 `r3RemoteProcess` and 1 `settingService` timeout/subprocess-exit issues; those files were untouched, and the related 66 tests all passed in an independent serial re-run. The first full run is not claimed all-green, and the whole suite was not re-executed.
- The final real SSH E2E **passed 4/4 specs**: `desktop-e2e-20260928171512189-p86116-9ec1bbe80ceb67aa`, covering RDUX-10/11 first-install/directory, SSH-P0-CONN-01/02 auth retry, CONN-06/07 missing-credentials and online reuse, and RDUX-LOG connection rejection. First install is **4 clicks, 1 input**, with assertions on the real version `3.12.2` and the absolute remote install location. 24 light/dark × 1440/900px screenshots of install/directory, selection screens and failure cards, plus a connection-rejection screenshot; checked against the 06 prototype. Screenshots are kept in the local artifact directory of that run.
- The case catalog and coverage matrix are synced. Pending cases were not auto-promoted or admitted to CI. The mobile `/remote` management entry is unchanged and follows the existing full regression; mobile relay, a physical phone and WSL/Docker real machines were not run, the latter two having DOM regression for the stage copy.
