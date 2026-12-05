# 08 - Disconnect experience and in-place reconnect

Status: done

**Parent spec:** [Remote connection interaction and visual experience optimization](./01-remote-connection-ux-optimization.md)

**Blocked by:**

- [03 - Remote connection presentation model, 5 states, and terminology](./03-presentation-model-states-and-glossary.md): the banner and project-row states both read from the presentation model.
- [04 - Wizard stop-bleeding and flow controller extraction](./04-wizard-p0-fixes-and-flow-controller.md): the wizard needs to land directly on the corresponding waiting point.

**Behavior to deliver:**

- **Conversation area on disconnect:**
  - A banner appears at the top of the conversation, stating the status and reason, with "Reconnect" and "Details" actions. If the remote still has tasks running, the banner says those tasks keep running.
  - The conversation page is no longer a blank area.
  - The input box keeps its draft but cannot send for now, with the reason explained. Nothing queues while offline, and nothing auto-sends after reconnecting.
- **Task views on disconnect:**
  - An offline project keeps one placeholder row in each of the timeline, grouping, pinned, and archived views.
  - ⌘K search shows readable copy.
- **Reconnect:**
  - When credentials are complete, clicking reconnect completes directly in the project row, without popping up the wizard.
  - When reconnect fails, the project row shows the failure reason; clicking opens the wizard's "connecting" screen with the log expanded.
  - When user action is needed (e.g. missing information), the wizard stops directly at the corresponding waiting point.
- **Unified entry rules:**
  - These four entries follow the same intent rule: the sidebar reconnect button, clicking an offline project row, "Connect" in the details card, and "Connect" on the settings page.
  - If an entry carries no directory, connecting leads into directory picking, with a "choose later" option.

Corresponds to the "conversation area" section of the parent spec, and the in-place reconnect and entry-intent parts of the "reconnect and recovery" section.

Scope:

- **Content-area placeholder**: the content area shows at least a "device not connected, continue this conversation after connecting" placeholder. Already loaded conversation content is kept read-only only while the existing owner still holds it; do not add a cache owner for this.
- **Send failure under a race**: show the classified error copy and offer "Reconnect". The feedback classification must not be written as "model call error".
- **"Choose later"**: add this option to the existing directory-picking step; [11](./11-connecting-and-directory-screens.md) keeps it when redoing the directory screen.

**Prototype review conclusions** ([06 review conclusions](./06-interaction-prototype-review.md#comments)): the interface follows the approved prototype, and the following points defer to 06.

- The conversation banner uses a semantic color background as a whole block, a neutral state's title uses the primary text color, and "Details" plus the primary action sit on the right.
- When a connection fails or is reconnecting, already loaded content stays visible in a dimmed read-only look (no new cache owner); after an active disconnect with no loaded content, show the "device not connected, continue this conversation after connecting" placeholder.
- The input box keeps its draft, and the reason it cannot send is written next to the send button.

Acceptance criteria:

- [x] After an active disconnect, the conversation page shows the banner and placeholder, no longer blank. E2E covers the path that reproduced the blank page in the walkthrough.
- [x] The input box keeps its draft, sending is unavailable, and the placeholder text explains why; nothing queues and nothing auto-sends after reconnecting. Needs a conversation-area test.
- [x] When a send fails due to a race, the classified error copy and "Reconnect" are shown, with the feedback classified correctly.
- [x] In every task view, an offline project keeps a placeholder row from which a connection can be initiated.
- [x] `SPARK_REMOTE_WORKSPACE_DISCONNECTED` no longer appears in ⌘K search.
- [x] In-place reconnect with complete credentials: no wizard pops up, the project row shows "connecting", and success does not disturb the user. E2E covered.
- [x] On reconnect failure, or when user action is needed, the wizard lands on the correct screen and waiting point. Needs wizard tests.
- [x] The four entries' intent rule is consistent; connecting from the settings page leads into directory picking, with "choose later" available. E2E covered.
- [x] Update the corresponding sections of the UX spec and navigation spec, and sync the E2E case catalog.
- [x] Commit locally only after all of these pass: `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, affected unit tests, affected SSH E2E.

## Implementation and verification record (2026-09-28)

- The disconnect conversation banner, read-only content/draft, send gating, task-view placeholders, classified feedback, and the unified reconnect entries are implemented. Ordinary failures and logs stay in the existing owner; when interaction is needed, control goes to the single wizard, keeping the original directory intent.
- Real-device mobile testing filled in the paths for unregistering invalidated services after a Source disconnect, keeping the current Root, and rebuilding the replayable bridge. An explicit reconnect success re-checks the workspace after the old recovery ends, avoiding lost recovery wakes or cross-project recovery; the corresponding race regression tests went red, then green.
- The standards and spec dual-track review has no leftover issues. `pnpm typecheck`, `pnpm lint` (0 errors, 64 existing warnings), `pnpm architecture:check --changed` (0 violations), E2E type and fixture checks pass; targeted unit tests pass. The full unit tests ran with the repo-provided `SPARK_TEST_POOL=forks pnpm test:unit`: 2,033 files / 18,694 items pass, 2 files / 14 items skipped per config; the only failing file's two old assertions still required the sidebar to open the wizard directly. After the contract confirmed by this ticket was updated to the unified project reconnect entry, the final rerun of all changed unit tests plus the failing file serially: 20 files / 294 items pass. Only test assertions and an initialization error check were changed at the end, no production code changed, and the whole full suite was not repeated; the first full run's exit code is not written up as success. The earlier default-thread-pool memory overflow is likewise not passing evidence.
- Local Electron RPN E2E PASS: `desktop-e2e-20260927163345863-p2314-13cd15bfd21db756`, covering the offline placeholders in grouping, timeline, pinned, and archived, plus device details and credential-waiting entries.
- Real SSH E2E PASS: `r3-server-rdux08-visual-20260928-04`, covering the original blank-page path, draft kept and not submitted, in-place reconnect with complete credentials, and "choose later" after connecting from the settings page; desktop 1400/480px light/dark theme screenshots reviewed.
- Real mobile relay + SSH E2E PASS: `r3-server-rdux08-mobile-20260928-11`. Covers the desktop continuing to run when the mobile network drops, mobile replay recovery, dual-end FIFO without loss or duplication, no added Host/SSH/Agent, and the mobile banner, draft send-blocking, mobile in-place reconnect, and 390px light/dark themes after an SSH Source disconnect.
- SSH parameters come from the repo [harness](../../../harness/remote/README.md), which creates an isolated container and generates and injects temporary credentials. The first bypass of this entry caused missing environment variables; it does not mean the user needs extra configuration. The test account isolates the online marketing popup through the existing account mock, and completes the first-run onboarding preference initialization through the normal UI. The test environment is macOS Desktop → a local isolated Linux Docker container, mobile is a Chrome mobile viewport + real test relay; physical phones and cross-machine WAN are not covered.
- Candidate E2E remains pending; no manual promotion or Docker CI admission. Required checks, failing-regression reruns, and the diff self-check are done; committed locally per the implementation convention, not pushed.
