# 20: Create-project settings round trip with draft restore

Status: done

**Parent:** [#15 — 项目创建与远程连接管理分离](15-project-device-selection-and-connection-management.md) (Separating project creation from remote connection management)

**What to build:** The user clicks "Add remote device..." in the create-project device dropdown, entering the typed-addition window in Settings; on foreground success they return to the same project draft with the new device selected, and on cancel the original selection is restored. Project name and directory are not lost across pages, and an existing directory still requires the switch-device confirmation.

**Blocked by:**

- [#17 — 按类型添加 SSH／WSL／Docker](17-typed-remote-device-addition.md) (Adding SSH/WSL/Docker by type): provides the full add path inside Settings.
- [#18 — 直接创建项目与选择已有设备](18-direct-project-creation-and-device-selection.md) (Direct project creation and existing-device selection): provides the form to restore, the single draft, and the device-switch confirmation.

**Spec coverage:** Q1, Q7, Q10, Q12; RDUX15-04's project entry, RDUX15-11, RDUX15-12, RDUX15-13, and RDUX15-20's cross-page draft protection; RDUX15-23/24/25 cover focus, layout, and capability gates.

```mermaid
flowchart TD
    A[Original project draft] --> B[Settings: add remote device]
    B -- foreground success --> C[Restore same draft]
    C -- no selected directory --> D[Select new device, keep name]
    C -- has directory --> E[Confirm whether to switch device]
    E -- accept --> D
    E -- decline --> F[Original device and directory unchanged, new device added]
    B -- cancel --> G[Restore original name, device, and directory]
```

## Acceptance criteria

- [x] The add entry in the project device dropdown closes the original menu and enters "Settings → Remote devices", opening #17's typed-addition window directly; whether Settings is already open or remounts, this navigation intent is consumed exactly once.
- [x] Across pages, the original project draft's single owner retains the name, device, and source folder; navigation carries only the originating location and a draft reference, copies no second writable draft, and saves no password in the return intent.
- [x] On foreground connection success with the original intent still valid, return to the same creation form with the name kept; when the original draft has no directory, select the new device, and project and task counts do not increase before explicit creation.
- [x] When the original draft already has a directory, the return must go through the same confirmation as a normal device switch. Accepting clears the directory and selects the new device; declining keeps the original device and directory, and the new device stays added and selectable later.
- [x] Cancelling on the add form, mid-connection, or while waiting for credential/install confirmation all return to the original project draft with original values restored; no saved connection record is deleted, no connection shared by other projects is dropped, and cancel is not read as abandoning the project draft.
- [x] An add failure stays in the add flow with the config and a comprehensible error kept, allowing fix-and-retry; eventual success or cancel still returns to the same valid initiating intent.
- [x] After the original draft is explicitly abandoned, replaced, or its flow has gone stale, late connection and settings-navigation results must not reopen the old form or overwrite the new draft; cleanup only touches this session's exclusive resources.
- [x] One round trip restores exactly once; page timing is not fixed with delayed jumps, timeouts, or polling, and drafts are not additionally persisted across restarts.
- [x] With keyboard, top-level Esc semantics, return focus, Chinese/English, current light/dark theme, and narrow windows, the foreground round trip and switch confirmation can all complete; platforms without device-management capability do not expose jumps that cannot complete.
- [x] Real-entry E2E and the necessary timing integration tests were added before wiring navigation; before deleting the now-replaced standalone add-connection wiring, its other callers were confirmed still usable.

## Verification

- From the real project form, add a device with both empty-directory and existing-directory drafts, exercising success, decline-switch, accept-switch, failure-retry, and cancellation at each waiting stage, checking original values, device state, and project counts item by item.
- Do not bypass the navigation under test by opening the add window directly; verify both Settings' first mount and section switching when already open, preventing double consumption and wrong returns.
- Delay connection/credential results at existing service seams and release them after abandoning or replacing the original draft, asserting the old form does not resurrect and the new draft or shared projects are unaffected.
- Implementation must pass typecheck, lint, the architecture gate, affected unit tests, the corresponding Desktop E2E, and applicable platform/theme regression; record real remote evidence and unverified items.

## Scope and handoff

- This ticket owns the foreground project-draft round trip and does not depend on [#19](19-add-existing-remote-project.md)'s existing-project list or [#21](21-chat-settings-round-trip.md)'s chat round trip; it can proceed once its preconditions are met.
- The background-success branch that only notifies and requires explicit user resume is delivered by [#22](22-background-connection-and-explicit-resume.md). This ticket does not move the connection-completion intent into the task protocol and does not modify the Host's connection state machine.


## Implementation notes

- `ProjectEditor` keeps the original instance and the single draft; `ProjectCreation` stores only this round trip's return reference and collapsed state. Settings navigation copies no name, directory, or credentials.
- Root saves the original owner reference plus the exact tab/workspace identity via `returnTarget`; success and explicit cancel consume the reference first, then return. A stale owner, tab, or workspace is not restored. Connection collapse is not treated as cancel; background continuation is wired by #22.
- The returned new device still calls the original `changeDevice`, reusing the directory confirmation. After the old draft unmounts, late device results and project-entry registration results must not affect the new draft.
- New candidates use the no-account E2E startup contract; a fake OAuth would trigger the real control plane's login-expired dialog and cover the project entry. The project-return test only waits for the connection window to complete and must not misread the subsequently normal switch-device confirmation as a connection failure.
- TODO (deferred with user confirmation): real WSL and mobile remote-control verification, not substituted by local SSH or shared-component tests.

## Verification results

- `pnpm typecheck`, `pnpm lint` (0 errors, 208 pre-existing warnings), architecture gate (0 violations), E2E type and fixture checks all passed.
- Affected tests from the implementation baseline: 405 files, 4589 tests passed; the test-selector helper suite passed. The new no-account startup regression (26 tests) and the project-draft/connection-timing targeted tests passed.
- macOS native real SSH E2E passed: `desktop-e2e-20261012110624292-p87138-e361604dfca379e7`. Covers the real project entry, form cancel, mid-handshake cancel, wrong-password fix, decline/accept switch-device confirmations after a successful return, directory-less drafts, and no implicit project creation.
- 8 groups of foreground round trips across Chinese/English x light/dark theme x 1440/480px passed, with focus and button reachability; screenshots were captured after transitions ended and inspected. The test remains pending, not promoted or added to CI.
