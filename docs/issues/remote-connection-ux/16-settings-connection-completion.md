# 16: Standalone connection completion in Settings

Status: done

**Parent:** [#15 — 项目创建与远程连接管理分离](15-project-device-selection-and-connection-management.md) (Separating project creation from remote connection management)

**What to build:** When the user adds or connects a device from Settings, after authentication, any required install confirmation, and a successful connection, they stay on the remote devices page with that device focused; they are no longer asked to pick a directory or create a project. An explicit open-existing-project action still returns to the original project. Land this runnable, verifiable path first, so the later typed-addition flow and project entries reuse the same connection flow.

**Blocked by:** None (can start immediately).

**Spec coverage:** Q1, Q8, Q12; RDUX15-10, RDUX15-18, RDUX15-21, RDUX15-22, plus RDUX15-20's connection-flow invalidation protection. RDUX15-23/24/25 cover the settings interactions, visuals, and capability boundaries this ticket touches.

```mermaid
flowchart TD
    A[Settings: add or connect device] --> B[Authenticate / required confirms / connect]
    B --> C[Device connection complete]
    C --> D[Stay in Settings, focus device]
    E[Explicit open-existing-project] --> F[Same connection flow, keep project intent]
    F --> G[Continue original project]
    B --> H[Failure: keep config and reason, retryable]
    B --> I[Cancel: revoke this request, keep original page]
```

## Acceptance criteria

- [x] First tidy the existing connection-completion seams, distinguishing completion intents: device management, continue to directory selection, continue to existing-project selection, and restoring the original project. Keep existing auth, install, upgrade, and connection capabilities; build no separate physical connection chain or task owner; legacy callers can still complete with the original intent before migration.
- [x] From Settings' add-device and existing-device plain-connect entries, success leaves the user on the remote devices page with the device focused; the directory picker and project editor do not auto-open, and project and chat counts do not increase.
- [x] The settings device card's explicit project actions, sidebar original-project reconnect, and startup restore still use the original project and directory; credential top-up, install, upgrade, and retry do not turn them into device-management completion or new-project creation.
- [x] Failure keeps the current config plus a comprehensible error and allows editing and retry; close, cancel, or Esc on the connection interaction layer only cancels this unfinished flow. Dropdown and confirmation layers still consume their own Esc first and never close multiple layers at once.
- [x] Cancelling deletes no saved connection record and closes no device connection shared by other projects; closing the UI after a successful connection keeps the device online. This session's exclusive temporary attachment is released per the existing lifecycle.
- [x] After cancellation or invalidation of the initiating intent, late credentials, install confirmations, and connection results cannot reopen the UI, switch projects, or commit stale navigation; this is decided by request ownership, not timeout compensation.
- [x] Failure, cancellation, or reusing an online connection does not unconditionally save this attempt's password or overwrite existing credentials; reusing the same Source produces no duplicate device.
- [x] Settings' success, failure, and needs-attention states match device facts; keyboard focus, status text, Chinese/English, and the current light/dark theme all work. The Web/mobile device-management capability gate is not relaxed.
- [x] Tests were added before code changes, the verification below was completed with actual evidence recorded; related specs and test assertions were updated with this ticket's completed behavior, and goals still owned by later tickets were not written up as implemented.

## Verification

- From the real Settings entries, run add-device, existing-Profile connect, and explicit open-original-project, asserting the final page, device state, and project/task counts. Use the existing real remote test chain to prove connection success, credential top-up, install confirmation, and original-project restore.
- Control cancellation and late results at existing UI/service seams, asserting observable navigation and project side effects; reuse the credentials and shared-connection contract to verify unused credentials do not overwrite existing values.
- Cover current light/dark, Chinese/English, and narrow windows, recording the actually exercised SSH, WSL, Docker, and OS scope. Component stand-ins or old run results cannot substitute for real-chain evidence.
- Implementation must pass typecheck, lint, the architecture gate, affected unit tests in scope, and the corresponding Desktop E2E. When shared modules touch Web/mobile, run the applicable regression; when blocked by the environment, list the unverified items instead of marking done.

## Scope and handoff

- The necessary completion-intent tidying lands in this ticket and is accepted through the full settings connection path; no separate delivery of a new abstraction with no real caller, and no new "save Profile only" API, database migration, or workspace identity format.
- The typed-addition UI is delivered by [#17](17-typed-remote-device-addition.md); direct project creation by [#18](18-direct-project-creation-and-device-selection.md). During migration the existing entries stay usable; flows later tickets still depend on are not deleted in one go.
- Background progress placement and explicit-resume interaction are delivered by [#22](22-background-connection-and-explicit-resume.md); this ticket's foreground cancellation, credential protection, and late-result isolation must land independently and cannot be deferred to that ticket.

## Implementation boundaries and todos

- The settings device card's current directory history contains only Source and path, not an existing-project list with original project IDs. This ticket keeps its compatible directory paths; explicit original-project reconnect keeps using the existing `preferredProjectEntryId` / `preferredWorkspaceTabId`. Projects are not inferred from identical directories; formal existing-project selection is delivered by #19.
- TODO: per the user's authorization this round, WSL and mobile real chains are not verified for now. Keep the capability-gate regression; do not report them as real-chain passes.

## Verification record (2026-10-12)

- macOS native Desktop E2E: `conversation-session-settings-connection-completion.test.ts` 2/2 passed. SSH add, plain Profile reconnect, online reuse with a wrong new password, Docker standalone user environment, Esc cancel, device focusing, and original-project identity restore all passed over real connections. The Host public read API confirmed 1 local project and 0 tasks before and after each device operation.
- Device and cancellation evidence: `packages/desktop/.e2e-artifacts/desktop-e2e-20261012101254815-p39412-0d279d20ad5c072b/`. Contains 8 screenshots across Chinese/English x light/dark theme x 1440/480px; representative screenshots were inspected. The final run used build artifacts verified file-by-file against source maps; connection, install, and Host were not replaced.
- Existing-credentials regression: `conversation-session-ssh-remote-wizard-credentials.test.ts` 1/1 passed, covering missing-credential backfill after a cold reload and reuse of an already-online connection. Evidence: `packages/desktop/.e2e-artifacts/desktop-e2e-20261012101356498-p39966-214ee0d1c7e9b02c/`.
- Unit tests: 659 test files selected against baseline `e98b230336`, 6358 cases passed, plus 34 Node script checks passed; the no-account startup config added later passed affected verification per file. Targeted regressions passed: 32 connection-flow cases and 24 startup-credential cases.
- `pnpm typecheck`, Desktop E2E typecheck, `pnpm lint`, architecture gate, fixture check, changed-code format, and diff checks all passed. Lint keeps 208 baseline warnings with no new errors.
- This round's real execution scope was SSH/Docker on macOS Desktop + a Linux container. WSL and mobile were deferred per user authorization; no real E2E ran on Windows/Linux desktop, so they are not counted as passing.
