# 04 - Desktop Login Gate and Remote Control Lifecycle Linkage

**What to build:** When a logged-out desktop user opens the remote control dialog they see "login required" with a login entry, and main neither registers a device nor connects to the relay; after the user logs in, main gets notified, and if a "previously enabled" target exists and the window workspace is synced, remote control auto-recovers; after logout, remote control stops immediately and stays at `auth-required`; at app startup with no JWT, the recovery flow stays at `auth-required` waiting for login. Includes one desktop E2E.

**Blocked by:** 03

**Status:** in-progress

**Parent:** [Web remote over Relay V2: phone connects to desktop after login](./01-relay-v2-login-pairing.md)

## Acceptance Criteria

- [ ] Docs first: `relay-v2-pairing.md` gains the login/logout and remote-control lifecycle sequence diagram plus `auth-required` semantics; the architecture doc's "enabled-state recovery after desktop app restart" section is updated to require waiting for JWT; list the zh-CN/en-US copy table of the `auth-required` state (title, description, login button) for confirmation.
- [x] The remote-control state gains an `auth-required` presentation: the dialog shows "login required" copy with a login entry (reusing the existing login trigger), showing no QR code; zh-CN and en-US copy complete.
- [x] Visual check: after implementation, provide dialog `auth-required` state screenshots (dark/light themes × zh-CN/en-US), produced incidentally by this ticket's E2E.
- [x] Add a renderer→main one-way IPC login-state notification (login success / logout), sent by the renderer on OAuth session changes; the protocol uses strict types and runtime schema validation.
- [x] On "login success", main: if an enabled target exists and that window's workspace is synced, retry recovery; on "logout": stop the current runtime, set state to `auth-required`, keep the enabled record. At app-startup recovery with no JWT → stay at `auth-required` waiting for notification, starting no host, remote session or Agent runtime.
- [x] Tests (manager public interface + fake login-state source): no JWT refuses startup with no HTTP/WS calls at all; a login notification triggers recovery; a logout notification stops and keeps the enabled record; startup recovery waits with no JWT. The IPC schema has a test rejecting invalid fields; the dialog `auth-required` state has a render test.
- [ ] One desktop E2E: opening the remote control dialog logged out shows login required, and main initiates no registration or relay connection; added, verified and promoted per the E2E workflow skill.
- [ ] `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, affected unit tests and the new E2E pass.

## Implementation and Verification

- Added the login lifecycle sequence, bilingual copy table, strict one-way IPC, manager login gate/recovery, and the login entry. Remote-control workspace switched to full-snapshot sole entry; regressions cover waiting for login, closing the target during disk reads, a remote placeholder missing its session, duplicate notifications and late async results.
- Desktop pending E2E passed 1/1 after a full build, with remote-control HTTP/WS counts both 0; dark/light × Chinese/English screenshots are under `packages/desktop/.e2e-artifacts/desktop-e2e-20260919054022407-p76850-149c65ccfe5737d4/`. Human confirmation requested, not yet promoted.
- Full-repo unit tests ran: 17,958 passed, 1 failed, 12 skipped. The only failure is `e2eRuntimePaths.test.ts` detecting the pre-existing `/tmp` literal in `feedback/manual-review/pending/feedback-upload-privacy.test.ts`; that file matches both the task-start baseline and HEAD, and a standalone rerun still fails. This ticket's final delta separately ran 10 files, 125 related tests, all passing.
- `pnpm typecheck`, `typecheck:e2e`, `pnpm lint` (60 existing warnings, 0 errors), `pnpm architecture:check --changed` and the diff whitespace check passed; both Standards/Spec re-reviews have 0 remaining findings.
- `e2e:fixture:check` currently only supports conversation-session/plugins, not the auth-config path; the no-model-request manifest is verified directly per this domain's existing contract.
- The user's existing 02/03 ticket changes were not modified. Per project rules, with full-repo unit tests not all green and human promotion incomplete, no auto commit for now. Mobile and Windows/Linux untested.
