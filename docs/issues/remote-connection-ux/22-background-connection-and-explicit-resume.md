# 22: Background Connection and Explicit Resume

Status: done

2026-10-14: this ticket keeps the completed background lifecycle contract. After explicit continuation from a chat source, the target now follows [#21's pending revision](21-chat-settings-round-trip.md): show remote folder selection and enter after the project is confirmed; this ticket's old evidence does not cover that new target flow. Background completion not stealing navigation, request invalidation and shared-connection protection remain in force.

**Parent:** [#15 — Separating Project Creation from Remote Connection Management](15-project-device-selection-and-connection-management.md)

**What to build:** when connecting a device, the user can choose 「在后台继续」 (Continue in Background), and view the same operation's progress, errors and pending items on the settings device card or the unfinished-connection item. Success only notifies completion and offers a continue entry, without stealing the current page; when the user explicitly continues, the original valid intent - project, existing project list or chat follow-up - resumes.

**Blocked by:**

- [#19 — Add an Existing Remote Project](19-add-existing-remote-project.md): background resume needs to keep the intent of continuing the existing project list, and must not fall back to new-project creation.
- [#20 — Project Creation Round-trip to Settings and Draft Resume](20-project-draft-settings-round-trip.md): provides the project draft's return and device-switch confirmation.
- [#21 — Mandatory Remote Folder Selection After Chat Connection, Then Enter Project](21-chat-settings-round-trip.md): provides the completion target for chat sources; this ticket's original completion record corresponds to its old version, and the new target must be verified separately.

**Spec coverage:** Q12, plus the background continuation of Q9/Q10/Q11; RDUX15-19, RDUX15-20, and re-verification of RDUX15-13/14/15/18/21's relevant background branches. RDUX15-23/24/25 cover progress handoff, explicit resume and multi-end boundaries.

```mermaid
stateDiagram-v2
    foreground connection --> background connection: continue in background
    background connection --> background pending: needs credentials or confirmation
    background pending --> foreground connection: user explicitly views and handles
    background connection --> background failed: failure
    background failed --> foreground connection: user explicitly fixes and retries
    background connection --> completion hint: success, no auto page jump
    completion hint --> resume original intent: user explicitly continues and the original intent is valid
    completion hint --> keep current page: original intent expired
    foreground connection --> cancelled: close / cancel / connection-layer Esc
```

## Acceptance criteria

- [x] 「在后台继续」 (Continue in Background) only collapses the interaction; it does not cancel the request or clear config and the initiating intent; recognized devices are picked up by the settings device card, unrecognized connections by the unfinished-connection item, and no device identity is fabricated.
- [x] The dialog, device card and unfinished-connection item show the same operation's real progress, errors and needs-attention states. After device recognition or reuse they correctly file under the corresponding device, without duplicating connections or copying log/state owners.
- [x] After the user manually leaves settings, background success does not open the directory page, project form or original chat, nor change the current task's device; it only notifies completion and offers an explicit continue entry suited to that source.
- [x] When the original intent is still valid, explicit continue can resume directory selection, the existing project list, the original project draft or the chat source's follow-up action; when the project already has a directory the original switch confirmation is still required, #20's protection is not bypassed, and no project or task is auto-created.
- [x] When an existing background flow occupies the connection entry, reopening from settings' 「新建连接」 (New Connection) or another device's plain connect button resumes the same flow. While the connection is in flight the background mark is removed and later results complete as foreground; when the connection has completed, the original completion action is consumed once, without parking on an empty connection-progress page or redialing. Close, cancel and expired resume still follow the original request attribution.
- [x] A background connection started directly from settings can return to the corresponding device-management state, without being pulled into project creation; closing the hint or UI after background completion does not equal disconnecting the device.
- [x] Background-failure and needs-credentials/confirmation states stay accessible; the user can view details, fix, retry or cancel; no failure window is forced open, and a real failure is not rewritten as a user cancel.
- [x] Closing or canceling an unfinished connection keeps the original request-invalidation semantics; background-continue and cancel are clearly distinguished. Canceling does not delete saved records or affect other projects' shared connections; temporary resources are cleaned only per this request's attribution.
- [x] When the original project/chat draft was abandoned, the original entry expired, or the request was canceled or replaced, late results do not revive old UIs, and old continue actions do not overwrite new drafts or steal navigation. Repeated viewing or clicking continue does not duplicate connections, project saves or completion submissions.
- [x] The timing from foreground to background, device recognition, pending resume and success hints is all driven by existing request and completion events; no timers, independent polling or cross-restart draft storage is added to patch state sync.
- [x] Progress items, errors, pending items and continue actions are reachable by keyboard, in Chinese/English, current light/dark themes and narrow windows; hints do not rely on color, focus is sensible after resume, and long device names and errors do not cover primary actions.
- [x] Desktop and phone keep using the original Host and continuous/replayable boundaries; background connection creates no separate session for the phone, and Web/phone management capability is not expanded because of shared UI display.
- [x] Background full-path and invalidation-timing tests were added before implementation, with explicit resume acceptance per source completed; after replacing the sidebar's old collapsed-progress entry, confirmed no duplicated cards, duplicate resume entries or unconsumed old wiring remain.

## Verification

- Initiate connections from settings, project creation, chat and the existing-project selection paths respectively and move them to background; after the user leaves settings, make the operation succeed, fail or need attention, asserting the current page and inputs stay unchanged and the state has an accessible home.
- For valid sources, continue explicitly and check the resume target, original draft and device-switch confirmation; for expired sources and repeated continue actions, assert no old navigation, project additions or duplicate connection side effects.
- Control cancel-then-success, late credentials, late install confirmation and source invalidation on the existing UI/service ports, reusing the real SSH/WSL/Docker chains to verify actual progress and install waiting; record the real execution scope per type and OS.
- Implementation must pass type checks, lint, architecture gates, affected unit tests, corresponding Desktop E2E, applicable Web/phone regression and visual/keyboard checks. New E2E keeps evidence per the original candidate review process; this ticket's completion does not equal formal/CI admission.

## Scope and handoff

- This ticket is the complete delivery of background behavior, not a unified retest ticket for the earlier ones. #16–#21's foreground cancel, credential isolation, late-result protection, theme and applicable-platform regression must be completed at their own acceptance.
- Only integrate background continue and resume for the sources accepted this round; no rework of the physical connection state machine, remote task running, message recovery protocol or the device card's full visuals.
- The completion record only lists this ticket's actual implementation and executed evidence; it does not auto-close or modify parent #15, and earlier tickets' old PASSes are not treated as verification of the new background path.

## Completion Record (2026-10-12)

### Implemented

- Project directory, existing project list, project-add-device, chat-add-device and settings share Root's connection flow. The production-call-less `ProjectConnection` and old sidebar slot were deleted; static `dep:refs` is 0, and old temporary attachment tests moved into the unified flow.
- Background keeps only the original request and a one-shot completion action. Device-management success releases this exclusive attachment immediately; other sources keep necessary sessions. Explicit continue is validated by entryEpoch and live Source state; cancel, replacement, source invalidation or repeated continue delivers no stale results, and sessions reused by other projects are not released.
- The settings card and unfinished-connection item read the same credential-free UI projection. Publishing and subscribing Contexts are separated, avoiding projection write-back triggering its own render; no connection owner, log cache or polling timer is added. The success notification offers continue and close; closing the notification does not disconnect the device.
- Background cancel does not activate the original tab; the project portal stays hidden until the user returns to the original tab, and chat cancel does not steal focus. After an async continue completes, the Root entry gate is released, and later additions are not blocked by old requests.

### Actual Verification and Evidence

| Actual run                | Results and scope                                                                                                                                                                                                     | Evidence directory (`packages/desktop/.e2e-artifacts/`)                         |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| macOS native background candidate | 1/1 PASS: five entries/follow-up branches - settings, project-add, offline directory, existing project list, chat; real SSH success/auth failure and Docker install pending-confirm/success; no navigation stealing, explicit continue, project and task identity/draft kept, cancel not reviving; Chinese-English/both themes/480px, wide-window notification and device card | `desktop-e2e-20261012113752972-p61904-ed5d187f22de48de`                        |
| foreground #20/#21/#19 regression | three items, each 1/1 PASS: original project draft directory-switch confirmation, chat text attachment/project and focus, existing-project identity/old-list cancel. This batch's fourth original-project handoff item was intercepted by a fake OAuth precondition and is not recorded as PASS | `desktop-e2e-20261012113931623-p66484-a0568e0c04891939`                        |
| original project handoff targeted rerun | 1/1 PASS: after the Personal-only startup precondition fix, the default line, fallback failure and entry removal during bind commit no old navigation | `desktop-e2e-20261012114148131-p72672-335281107679ef8c`                        |
| UI/flow timing and component tests | background failure/missing credentials/install/update waiting, late confirmation and results, Source disconnect, repeated continue, shared session release, publish loop and async gate, source invalidation; affected scope 669 files / 6488 tests PASS; startup precondition targeted tests 30 PASS | this ticket's workspace test logs; core #185/gate location screenshots saved separately in `project-device-22-diagnostics` |

- Final `pnpm typecheck`, `pnpm lint` (0 errors; 208 pre-existing repo warnings), default `pnpm architecture:check --changed`, fixture checker, format and diff checks pass. The affected-test baseline is `9c94409bca387d129516500cb9b60ee18c2b948f`. Early trial-run failures and old tickets' PASSes are not counted into this ticket's new-path results.
- Success and regression evidence was copied to the above directories in the integration worktree. The 10 source trees were checked before reusing remote assets; the UI was rebuilt from this round's source. The candidate stays `manual-review/pending`, not promoted or added to CI.
- TODO (explicitly deferred by the user): real WSL, real phone/relay. Windows/Linux native UI was not run on this machine; multi-end Host/continuous/replayable boundaries are regressed by existing protocol and affected unit tests, not real-device PASSes for those platforms.
- Parent #15's status was not modified; local commit only, no push, no MR.

2026-10-12 this round's review-fix re-verification: the background candidate passed 1/1 on macOS native Desktop + independent Linux SSH/Docker containers, additionally verifying the plain settings entry resumes the same operation during connection and after completion, and the completion result is consumed only once; evidence `packages/desktop/.e2e-artifacts/r3-server-review-20261012-background/`. The old three-screen candidate synchronously verified the in-settings progress card and new-after-explicit-cancel, 1/1 PASS, evidence `r3-server-review-20261012-threescreen-r4/`; a real run also found the shared disconnect helper returns to the sidebar while the old assertion still waited for the settings card - changed to operate on the Source card and verify the offline state, with no product timeout modified.

The remote full-regression list gained this round's five candidates, still pending, not formal/CI admission. The list regression went red then green, 12/12 PASS. The final Desktop was built from the current source, with the five key UIs' sourcemaps matching source verbatim; the ten remote source trees and the Linux archive's descriptor SHA/size were checked. Build credentials are in `packages/desktop/.e2e-artifacts/r3-server/review-final-build-source-verification.json`. The early runner argument-validation failure, the Electron session startup timeout under heavy load and the migration-omission failure are each kept separately, not counted as PASS.

In this round's affected-test first run, only the list cases exceeded the original 30-second limit under parallel build/typecheck load; the other 408 files, 4688 tests passed; after the load ended, the original command ran targeted-serial 12/12 passing, with no code or timeout modified. Root typecheck, lint, architecture gates and the final Desktop E2E typecheck pass; the four E2E fixtures and all changed-code formatting pass, and the new auth fixture passes 2/2. Final code lint is 0 errors, keeping the connection flow's existing max-lines warning.
