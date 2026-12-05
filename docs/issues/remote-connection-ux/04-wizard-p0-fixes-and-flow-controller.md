# 04 — Wizard Stopgap Fixes and Flow Controller Extraction

Status: needs-triage

**Parent spec:** [Remote Connection Interaction and Visual UX Optimization](./01-remote-connection-ux-optimization.md)

**Blocked by:** none; can start immediately.

**Behavior to deliver:**

First fix several issues in the connection wizard that leave users stuck:

- **Missing saved password**: the primary button becomes "Add password"; clicking returns to the form and focuses the password field.
- **Target device already online**: tell the user plainly "Existing connection used directly", and do not save the newly entered credentials.
- **While connecting**: the primary button becomes "Cancel connection" and is clickable.
- **WSL and Docker connections**: stage copy no longer shows SSH wording.
- **User-initiated cancel**: no longer shown as an error.

Then, with behavior unchanged, extract the wizard's flow into a testable controller, covering entry intent, wait points, collapse and close, and result destination. This makes the three-screen rework ([10](./10-three-screen-wizard-and-selection.md), [11](./11-connecting-and-directory-screens.md)) easier to change.

Scope:

- **Wizard P0 defects**:
  - Clicking "Retry" with missing credentials fails repeatedly.
  - A target device already online is silently reused with no prompt at all.
  - The primary button stays unclickable while connecting.
  - WSL and Docker connections show SSH stage copy.
  - After the user cancels an install, the UI shows a red error panel.
- **Pre-refactor**:
  - Extract the flow controller, keeping all observable behavior unchanged.
  - Existing wizard tests assert by intercepting subcomponent props; the flows covered this time must be rewritten as tests that assert behavior through the DOM and service ports.

Acceptance criteria:

- [x] **Missing credentials**: the primary button shows "Add password"; clicking returns to the form and focuses the password field, with no more inevitably-failing retry loop. Wizard tests and E2E coverage required.
- [x] **Target device already online**: when manually creating a connection whose target is an already-online device, show "This device is already connected via `<connection description>`; existing connection used directly", and do not save the newly entered credentials. Test coverage required.
- [x] **Connecting**: the primary button is "Cancel connection" and enabled; on successful connection, it advances to the next step automatically.
- [x] **Stage copy**: SSH, WSL and Docker each have their own stage copy, in both Chinese and English.
- [x] **Active cancel**: after the user cancels an install or a connection, the UI shows "Cancelled", not an error panel.
- [x] **Pre-refactor**: after the flow controller is extracted, the same batch of behavior cases passes before and after the rewrite; newly written tests no longer intercept subcomponent props.
- [x] **Update the spec**: write the "already-online reuse prompt" into the UX spec. Other defects are traced with regression tests.
- [x] **Required checks**: `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, affected unit tests and affected SSH E2E all pass, then commit locally.

Acceptance record (2026-09-27): `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed` and `pnpm --filter @spark/desktop typecheck:e2e` pass; `pnpm test:unit --retry=1` full run: 2,028 files, 18,628 tests pass (14 pre-existing tests skipped), and the final flow close-out change was additionally verified by 34 wizard DOM cases. SSH CONN-01/02, CONN-03 and CONN-06/07 ran for real across three specs and passed; artifacts in the [SSH P0 plan](../../testing/ssh-remote-p0-e2e-plan.md#rdux-04-向导回归). Standards / Spec two-axis review has no unresolved items; the new E2E stays pending, not yet manually promoted.

## 2026-10-20 New-Connection Form Missed the Online-Reuse Prompt

This round was reopened because of this item; the checkmarks and acceptance record above belong to 2026-09-27 and do not mean the current entry has passed.
As the user asked, only the business issue is recorded; business implementation is not modified.

staging `52cd1bc1d3`, run `r3-server-pending-52cd-b-pending-wizardcredentials`:

1. Save a real SSH device; after fully exiting the old process, delete the password value and keep the reference.
2. From the project form, pick the saved device, "Connect and browse"; the password field auto-focuses; after filling in the password, the real connection succeeds.
3. Manually add the same online target, entering a different password. 16:44:02.549 initiates the connection, 16:44:02.577
   renderer attachment ready; the Host still has only one physical connection, and the page returns to the project form with the online device selected.
4. Observing continuously for 30 seconds from the 16:44:02.578 submit return, the "existing connection used directly" prompt never appeared;
   CONN-07 fails. The failure recording and runtime logs are in the run directory above; the original prompt assertion was not weakened.

The earlier round a failed only because the test looked for the old device card in a blank new-connection form, fixed using the existing
`openSSHSourceDirectory`; round b actually walked through the missing-password recovery before this issue was exposed.
This failure must not be attributed to the old renderer attachment race, and CONN-06 passing must not be written up as the whole case passing.

Wiring basis: the [flow controller](../../../packages/ui/src/remote-connection-flow/index.ts)'s
`addingDevice` directly shows settings; the new entry clears `pendingCompletionIntentRef`. Only the old
`selectionStep.onNewConnection` sets `announceReusedConnection=true`; the current category form's
`settingsStep.onKindChange` and the submit path do not set that flag.
The prompt of [Root](../../../packages/ui/src/root/useRemoteWorkspaceHistory.ts) depends on
`reusedConnectionTarget && feedback.announceReusedConnection`。
This shows the new entry dropped the prompt intent; this round did not directly capture the returned object, and no claim of having verified the credential-saving boundary is made on that basis.

```mermaid
sequenceDiagram
    participant U as New-connection form
    participant F as Connection flow
    participant H as Host
    participant R as Root prompt
    U->>F: add the same online target
    Note over F: the new entry does not set announceReusedConnection
    F->>H: connect
    H-->>F: connection succeeded, reuse existing connection
    F-->>U: return to project form
    Note over R: the prompt gate lacks the feedback flag
```

A later fix should preserve the reuse-prompt intent in the current new-connection entry, and verify the prompt and that the unused password does not overwrite the original credentials using the real current entry.
Do not change it to accept silent reuse, and do not click the retired selection screen to turn the test green.
