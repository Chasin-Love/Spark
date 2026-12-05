# 18: Direct Project Creation and Selecting an Existing Device

Status: done

**Parent:** [#15 — Separating Project Creation from Remote Connection Management](15-project-device-selection-and-connection-management.md)

**What to build:** after clicking 「项目 +」 (Project +), the user directly fills in the name, picks the device and source folder, and completes project creation. When an existing remote device is online, browse directories directly; when offline, the user explicitly initiates the connection, completes necessary confirmations inside the project flow, then continues picking the directory.

**Blocked by:** [#16 — Independent Connection Completion in Settings](16-settings-connection-completion.md). This ticket reuses its intent-following connection flow for project operations, no longer maintaining a competing connection-completion path.

**Spec coverage:** Q1, Q3, Q4, Q6, Q7; RDUX15-01, RDUX15-02, RDUX15-03, RDUX15-06, RDUX15-07, RDUX15-08, RDUX15-09, RDUX15-17; RDUX15-18/20/21 cover this ticket's connection waiting and canceling, RDUX15-23/24/25 cover the shared project form.

```mermaid
flowchart TD
    A[project plus] --> B[name, device, source folder]
    B --> C[select an existing device, no connection initiated]
    C -- online --> D[add folder]
    C -- offline --> E[connect and select folder]
    E --> F[in-flow connection and necessary confirmations]
    F --> D
    D --> G[directory selection only updates the draft]
    G --> H[explicit project creation]
```

## Acceptance criteria

- [x] Removed the new-project local/remote type front screen and 「下一步」 (Next). The first screen contains the project name, device, source folder and the create action; both local and existing remote projects can be saved from this entry.
- [x] On open, defaults to the current task's device; with no current task, uses local. An offline current-task device stays selected with its state shown; later device snapshot refreshes do not override the user's already-made choice.
- [x] The device dropdown shows 「此电脑」 (This Computer), all added devices and their states; it includes recognized devices that are offline or have never opened a project on this machine, does not depend on the project open set, and does not mix in discovery candidates or unrecognized Profiles. Device identity is never guessed from display name or address.
- [x] Selecting a device itself does not connect, create a project or a task. An online device's 「添加文件夹」 (Add Folder) reuses that device's directory capability; an offline device shows 「连接并选择文件夹」 (Connect and Select Folder), and only clicking establishes the connection.
- [x] An existing device's connection progress, credential refill, necessary install/upgrade confirmations and errors are handled inside the project flow, without jumping to the settings add window; success opens the selected device's directory browsing, failure keeps the project draft and allows retry.
- [x] An empty-directory draft can switch devices directly; with a directory present, confirm first - accepting clears the directory and switches device, keeping the name; rejecting leaves device and directory fully unchanged. Confirmation and async directory returns must not cause partial modification.
- [x] An old device's directory read or system directory-picker response must not write into the new draft, reopen the old UI or trigger a save after a device switch, cancel or draft invalidation.
- [x] Local keeps supporting zero or more directories; remote must and can only select one fixed root, and editing an existing remote project cannot change its root. An unavailable directory or failed save stays in the form, creating no ghost project.
- [x] Selecting a directory only modifies the draft; only explicit creation saves the project. Closing this connection does not equal abandoning the original project draft, deletes no saved device, and does not affect other projects' shared connections.
- [x] The shared form keeps platform-injected directory capability; Web/phone do not treat the device the browser runs on as an accessible local filesystem, and do not open nonexistent device-management entries or create standalone remote sessions.
- [x] The form, device dropdown, switch confirmation and directory selection follow the design system, covering keyboard, focus, long device names/paths, Chinese/English, current light/dark themes and narrow windows.
- [x] This ticket's interaction tests were updated and run before implementation, keeping unmigrated entries usable; at acceptance, later tickets' add-device round-trip and existing-project secondary entries are not counted as delivered by this ticket.

## Verification

- Verify default values, candidate scope, online/offline device selection, switch confirmation and local/remote project saving from the sidebar's real plus entry; for a "recognized but never opened a project" device verify a project can actually be created, not just list visibility.
- Verify offline explicit connection and continuing directory selection after credential refill/install with real remote chains; delay directory responses on the existing UI port to verify draft isolation and cancel.
- Link this ticket's scenarios to the existing project input box, local directory selection and remote project contract tests, covering local zero/multi directories, remote single directory and invalid paths. Only assert external behavior, not fixed component internal state structures.
- Implementation must complete type checks, lint, architecture gates, affected unit tests, the corresponding Desktop E2E and applicable Web/phone regression of the shared UI; actual OS, theme and remote-type evidence is recorded separately.

## Scope and handoff

- This ticket only consumes already-added devices and can proceed in parallel with [#17](17-typed-remote-device-addition.md).
- [#19](19-add-existing-remote-project.md) brings existing-remote-project capability into the new form; before it completes, the currently usable existing-project entry is not removed.
- Adding a device entering settings and round-tripping the draft is done by [#20](20-project-draft-settings-round-trip.md); during migration the existing add-connection capability stays usable, leaving no dead buttons.
- Reuse the single project draft and the existing connection flow; no new cross-restart draft storage, project database or connection owner.

## Implementation notes

- When Web/phone have no Source management capability, device candidates only project Hosts from the existing `remoteProjectService` catalog; missing management capability must not be interpreted as having no devices, nor open device-adding permission because of it. Desktop still uses the full set of recognized Sources.
- The project flow's remote directory page and the old connection directory page share the first-continuous-run hint, writing the original `remoteBoundaryOnboardingVersion` only after it is shown; not shown, read failure and late results are not recorded as read.
- `ProjectEditor` is the sole draft owner of name, device and directory; `ProjectCreation` only holds the connection handoff and local member registration. The default device is sampled when the form first opens; Source snapshot refreshes do not change the selected value.
- Device candidates take the full set of recognized Sources; directory read/write follows the selected Host's project service. Only explicit creation registers membership for a Source with no project members; existing members get a generation recheck. On remote create-success with entry-registration failure, retries reuse the original project ID.
- Directory results are validated by draft generation. Connection credential refill, install and upgrade confirmations reuse the existing flow; releasing a temporary attachment does not affect attachments shared by existing projects.
- Before #22 lands the unified background-continue owner, project connections use `SSHDialog.allowBackground=false`. This is a capability gate, avoiding the old outer layer treating collapse as cancel; it opens after #22 completes, and the gate must not be read as background scenarios already accepted.
- The old VP08 Direct URL fixture does not belong to the Source selector; it switched to the dedicated project-metadata service's prepare entry; later project UI/remote-execution regression is kept. It does not prove the new Source dropdown behavior.
- TODO (user-confirmed deferral): real WSL and phone remote-control verification; not substituted by macOS SSH or shared-component unit tests.

## Verification result — 2026-10-12

- `pnpm typecheck`, `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm architecture:check --changed` pass. `pnpm lint` passes (208 pre-existing warnings, 0 errors).
- `pnpm test:unit:affected --base` on `26778bf6b4` passes: 692 affected files; plain Vitest 688 files, 6516 cases; isolated Vitest 1 file, 1 case; the Node test group passes. The subsequently added candidate-exclusion test `--files packages/ui/test/projectCreation.test.ts` passes (11 cases).
- Desktop native E2E `conversation-session-project-device-selection.test.ts` 2/2 passes, runId `desktop-e2e-20261012104747134-p27975-f98ece7e94e167c8`. Covers the real sidebar, keyboard, default device for no-task/local-task/online-remote-task/offline-remote-task, snapshot refresh, the component contract excluding unknown Profiles, local zero/multi directories, invalid directories, a recognized SSH device with no project members, explicit reconnect, device-switch confirmation and late directory responses.
- Both languages, light/dark themes, 1440px/480px screenshots sampled after actual CSS transitions finish; the create button stays visible. Evidence is kept in the integration workspace at `packages/desktop/.e2e-artifacts/<runId>/`.
- Remote run artifacts reuse #16's verified, Git-tree-identical CLI/shared/services/server/rpc/provider/client/CUA releases; this ticket's UI was first built from current source, and later test-only reruns checked the 5 core UIs' source maps for content equality item by item.
- The extra default-device precondition creates a real task through the shared history import without sending model requests; remote preparation goes through the real ScopedServicePort - adding workspaceIdentity to a local service port cannot be treated as a remote command.
- Not verified: real WSL and phone remote control, explicitly deferred by the user; other historical E2E migrated here were not run one by one and are not counted as passing. #22 continues to own unified background completion/resume and the final cross regression; this ticket did not pre-accept later tickets' capabilities.

## Review regression verification — 2026-10-12

- Existing devices' directories and existing projects' connections keep reusing Root's single flow; `connect-device` return intent keeps the original project tab, and only `add-device` round-trips settings. Background-continue's delayed snapshot errors are dropped by `entryEpoch` as expired results; valid entries still show the error.
- The project form and existing project list translate device-removed and connection-unavailable errors at the display boundary; internal error codes and other service errors are kept. Component regression covers Chinese/English visible text, delayed failures after cancel/replace entries, and valid-entry errors.
- `pnpm test:unit:affected --base` on `08b88d058f` passes: 658 Vitest files, 6410 cases; 4 Node files, 34 cases. `pnpm typecheck`, Desktop E2E typecheck, lint (208 pre-existing warnings, 0 errors), format check, architecture gates and the fixture check of the two modified E2Es pass.
- `conversation-session-project-device-selection.test.ts` 2/2 passes, runId `desktop-e2e-20261012-115251-590`. During a real offline connection, asserts the active tab of both the directory and existing-project intents keeps its original value and settings is not shown; includes Chinese/English, light/dark themes, wide/narrow window screenshots.
- `conversation-session-project-settings-return.test.ts`, `conversation-session-chat-device-return.test.ts`, `conversation-session-background-connection.test.ts` each 1/1 pass, runId `desktop-e2e-20261012-114912-766`. Cover add-device still round-tripping settings with the original draft kept, plus SSH/Docker background continue and cancel. The batch's two selection cases failed because the test left an English language state behind; after fixing the language assertion they all pass in the independent run above; the early batch is not reported as all-green.
- Evidence was copied to the integration workspace at `packages/desktop/.e2e-artifacts/<runId>/`. The final E2E rebuilt Desktop after typecheck; the 5 key UI sourcemaps match current source verbatim, and the 10 remote packages' Git trees match the reused verified run artifacts.
- The first affected-test run's two Office cases failed because the standalone worktree's external-link WASM was rejected by Vite; after fixing the local dependency layout, the targeted 15/15 and the full affected rerun both pass, with no product or assertion modified to dodge the issue. Real WSL and phone remote control stay TODO per the user's decision, not recorded as passing.
- This round's review-fix re-verification: `conversation-session-r3-boundary-ack.test.ts` 1/1 PASS on macOS native Desktop + independent Linux SSH container; device completion does not consume the hint early, the first project directory browsing shows the hint, and closing, a second project and app restart do not repeat it. Evidence `packages/desktop/.e2e-artifacts/r3-server-review-20261012-boundary/`, directory-hint screenshot checked.
- The phone shared-Host regression passed 1/1 on macOS Desktop + Chrome phone viewport, evidence `packages/desktop/.e2e-artifacts/r3-server-review-20261012-mobile-r3/`. Registered offline devices are selectable in the restricted channel, the existing-project entry is kept, there is no add-device entry, and original project creation/task persistence/draft reload still pass. Account and external relay use the existing loopback fixture; Main/Host/WebSocket/app RPC stay real; this does not represent the production relay or a real phone. The first two runs located a no-account pairing gate and the fixture's client scenes return-type error respectively; both only fixed test preconditions, no product gate modified.
