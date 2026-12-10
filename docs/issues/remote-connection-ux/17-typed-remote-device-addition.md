# 17: Add SSH／WSL／Docker by type

Status: done

**Parent:** [#15 — 项目创建与远程连接管理分离 (project creation separated from remote connection management)](15-project-device-selection-and-connection-management.md)

**What to build:** New connection in settings directly opens an add window categorized by SSH, WSL, Docker. The user picks a discovery candidate or fills in manually, explicitly clicks 「添加并连接」, goes through the existing auth and install flow, and on success sees the added device in settings.

**Blocked by:** [#16 — 设置内连接独立完成 (connection completion inside settings)](16-settings-connection-completion.md). This ticket depends on its connection-completion intent and the settings-scoped wrap-up, avoiding being taken to pick a directory after submitting the new form.

**Spec coverage:** Q2, Q4, Q5, Q8; the RDUX15-04 settings entry, RDUX15-05, and re-verifying RDUX15-10／18／21. RDUX15-23／24／25 cover the categorized form, platform limits and the settings entry gate.

## Acceptance criteria

- [x] Settings「新建连接」directly opens the categorized add window, defaulting to SSH; it never first shows a cross-type unified list including saved devices, and never asks to pick an existing device again.
- [x] SSH supports filling from config file Hosts and manual entry; the existing auth methods, credential input, advanced options, port validation and necessary error hints stay available.
- [x] On supported platforms, WSL offers distro discovery plus the existing manual entry; Docker offers container discovery and manual config. Each honors its own capability limits, never merging "Docker unavailable", "no running containers" and "discovery failed" into one empty state.
- [x] Selecting a discovery candidate only prepares the config, never dialing; the primary action is explicitly「添加并连接」. Discovery loading or failure never blocks other sources or the manual entries existing capabilities allow.
- [x] When switching connection type or target, a stale discovery response must not overwrite the new selection; credentials belong only to their target, and one device's password or key passphrase must not carry to another target.
- [x] Submission reuses the same auth, install, upgrade and connect flow. Success stays in settings and locates the device, never creating a project or chat; failure keeps the fixable form and error, never describing an auth failure as credentials already saved.
- [x] Configs for unidentified devices stay in settings'「未完成的连接」; after identification the device shows under its Source identity, and different Profiles of the same Source never form duplicate devices; no「仅保存」mode is added.
- [x] Cancel, close and Esc reuse #16's request-ownership protection, so existing connection records and shared connections are never misdeleted or disconnected; returning to the form fixes and retries, never again receiving stale requests' navigation or form overwrite.
- [x] Type switching, field labels, discovery candidates, errors and the primary action support keyboard, Chinese/English, current light/dark themes and narrow windows; unsupported platforms never show uncompletable entries.
- [x] Interaction tests were added before implementation; settings tests and helpers depending on the old selection screen were updated in sync, changing only the entry assertions this ticket completed, recording evidence and unverified platforms.

## Verification

- From the real settings entry, walk SSH, WSL and Docker discovery and manual config through to connection completion, asserting device state, settings locating and unchanged project count; WSL is verified in a supported Windows environment.
- UI integration tests control discovery response ordering, discovery failure and auth failure, verifying selection never dials, only explicit submit connects, and stale target results and credentials never pollute a new form.
- Reuse the real remote test chain to verify auth／install waits and failure retries; record the environment each type actually used, never substituting an SSH pass for a WSL／Docker pass.
- Implementing this ticket requires typecheck, lint, the architecture gate, affected unit tests and the matching E2E, plus applicable platform, theme and narrow-screen checks; new E2E registers through the existing candidate review process, never self-declaring formal／CI admission.

## Scope and handoff

- Jumping to this window from a project or chat and returning to the original draft is wired by [#20](20-project-draft-settings-round-trip.md) and [#21](21-chat-settings-round-trip.md) respectively; this ticket first fully delivers the add path inside settings.
- The product meaning of added-device candidates versus discovery candidates follows the parent spec. The project dropdown menu belongs to [#18](18-direct-project-creation-and-device-selection.md); this ticket changes no device or project identity and adds no auth capability.

## Deferred verification

2026-10-12: the user explicitly asked not to verify the following environments this round, keeping TODOs; not counted as passed.

- [ ] Real WSL discovery, manual add and connection completion on Windows.
- [ ] Real end-to-end regression of the Web／phone remote-control entry and the Host capability gate.


## Completion evidence (2026-10-12)

- Settings new-connection goes straight into the default SSH categorized form; SSH config, WSL distros and Docker discovery only fill config, dialing only on explicit「添加并连接」. The existing auth, install, Source merging and cancel ownership are kept.
- Type switching and SSH target edits clear stale credentials; late Docker responses from the first discovery and user-triggered refreshes both expire after the type's lifecycle ends.
- Verification: `pnpm typecheck`, `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm lint` (0 errors, 208 pre-existing warnings), the architecture gate (0 violations) and fixture check all passed. Affected root unit tests passed 668 files / 6391 tests; the final remote UI regression passed 28 files / 295 tests.
- Real macOS Desktop + dedicated Linux SSH / Docker environment ran `conversation-session-settings-connection-completion.test.ts`, 2 items passed: SSH config and manual fill, auth-failure fix, same Source different Profiles, already-online reuse, Docker discovery and manual fill, Esc cancel, settings locating and original project restore. Project count / chat count stayed unchanged across all add paths.
- Final evidence: `packages/desktop/.e2e-artifacts/desktop-e2e-20261012103617954-p8589-11f164b179b46093`, including 16 sets of categorized form rects and screenshots, 8 sets of settings screenshots, `settings-completion-facts.json` and the test report; covering Chinese/English, light/dark themes, 1440 / 480px.
- An early narrow-screen assertion read a middle frame of the existing 100ms `transition: all`. The run record shows in the 480px viewport the width transitioning from 672px to 448px (x=16), button right=447 / bottom=789.375, stable layout fully visible. The test now waits for the finite animation's `finished` before measuring, with no product layout change or product timeout added.
- The old three-screen / walkthrough settings entry assertions were migrated to this ticket's semantics; their full historical walkthroughs / background scenarios were not re-run, and historical PASS is not inherited. The new cases are still pending, not formal / CI admission.
