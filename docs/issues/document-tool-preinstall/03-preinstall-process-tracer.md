# 03 — Preinstalled Tool Process and Background Preparation Loop (tracer)

Status: done

## Parent

[01 — Desktop Document Tool Preinstall: LibreOffice](01-libreoffice-preinstall.md)

## What to build

Open up the narrowest complete path: after App startup, silently prepare resources in a separate preinstalled-tool process, and the user opening "Help → Preinstalled Tools" sees the real state.

- Add a resident preinstalled-tool process (per the spec's "terminology, scope and sole ownership"):
  - Main spawns it at App startup, tells it to wrap up at App exit, and forwards messages between the window and it; Main keeps no preinstall state.
  - After an unexpected process exit Main re-spawns it; the new process cleans temp directories and restores state, without auto re-downloading.
  - Spawning and wrap-up follow the existing scheduler process.
- Startup check: auto-preinstall is on by default. When resources are ready, reuse them directly; when not, prepare once in the background:
  download by manifest → verify size and SHA-256 → streaming extraction (preserving symlinks and executable permissions, checking path escapes) → run check → write the install record.
  The startup check only verifies the install record and required files; it does not rerun full validation.
- The Help menu gains "Preinstalled Tools" after "Resource Manager", opening a read-only version of option A's dialog: status label, progress bar or phase text. Buttons and toggles land in 04.
- No prompts pop up, and the Help menu item shows no status.
- Provide a test-only manifest override pointing at a small test package on a controlled HTTP service; production builds never read such overrides.

## Acceptance criteria

- [x] LOP-01: after a clean user-directory start, preparation runs only once; the main UI and plain chat are usable; no prompts; the dialog shows Preparing then Ready in order.
- [x] LOP-02: after App restart and workspace switch, resources are reused directly with no repeated download.
- [x] LOP-31: force-killing the preinstalled-tool process mid-preparation makes Main re-spawn it; no half-finished output is published; no auto re-download; the dialog shows the real state.
- [x] LOP-14 (partial): entry position correct; closing the dialog does not interrupt background preparation; the menu item has no status marker.
- [x] Main holds no preinstall business state; in-flight operations exist only in the preinstalled-tool process's memory.
- [x] Production logs record only phases, resource identities, errors and operation correlation, not progress per data chunk.

- [x] Review addition: initialization failure does not cause unbounded restarts; the current target-address isolation and plain-chat startup boundary were confirmed and regression-passed.

## Blocked by

- [02 — Install Contract and Agent Environment Injection](02-install-contract-and-agent-env.md)

## Verification

All done on a local macOS arm64 machine.

- `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed` and the affected engineering checks.
- Desktop E2E: with an isolated user directory, controlled HTTP service and a small test package, covering LOP-01, 02, 31 and LOP-14's entry part;
  new cases were promoted per the [E2E case lifecycle](../../../.agents/skills/e2e-case-lifecycle/SKILL.md).
- Runtime evidence: confirm in the resource manager or process list that the preinstalled-tool process starts and exits with the App; log excerpts attached.
- The UI visually follows option A of the prototype branch `prototype/libreoffice-preinstall-ui`; the implementation was rewritten per the spec and DESIGN.md, with no prototype code merged.

## Comments

### 2026-10-28 — P1 Option Authorized

The user approved target-address isolation. The Host's wait on preinstall initialization is removed; the preinstall owner captures expected initialization failures and publishes a manually recoverable failure state, keeping the process. Reproduce first with a real staging file conflict and the App public path, then accept plain chat, old-target isolation, retry and original-session continuation. The candidate stays pending.

- Real App red light: set an isolated release's staging to a plain file, keep a readable old-target record, and cold-start. In run `desktop-e2e-20261027234755817-p85480-21a09090f13ee373` the UI startup was blocked, with 148 forks, 146 initialization failures and 0 publishes in the log.
- Same fault green light: run `desktop-e2e-20261027235532815-p93185-269610ead2701322`'s startup candidate completed chat, the failure state, manual retry after removing the file conflict, and the original sessionId reading the new record. Only 2 forks (initial start and the case's deliberate cold restart), 1 expected failure, 1 publish; the worker PID was identical before and after retry. Main stores only static startup config, no install snapshot.
- The same batch's tracer, env and delete passed; the following controls, faults, clear-data, dual-release and empty went 5/5. Delete recovery still revokes all target records through the release gate; old versions and records are cleaned as a group, and live-call and native-process protection is kept.
- Root/CLI type and lint, architecture, E2E type/fixture checks and 35 affected engineering checks all pass; all candidates stay pending. Real remote and other systems were not re-verified; real LibreOffice/CDN acceptance is still recorded by 11/12. This round did not mix inherited uncommitted features into a separate commit; increments and evidence go to integration.

### 2026-10-28 — Completed

- Implementation commit: `825e9550b0f`. Based on integration branch `037bf23dc61`, including 02's install contract and 09's resource-identity precondition contract.
- An independent resident process handles record checking, preparation and atomic publishing; Main keeps only process lifecycle, the initialization barrier and request correlation. Even when macOS activate precedes config reading, the record-invalidation check cannot be bypassed. Crash recovery does not auto re-download.
- Spec 01 was updated before implementation: when the real CDN manifest is unpublished, `target: null` and the UI explains the current version does not provide tools yet, without fabricating release values or downloads; test coverage is limited by compile-time flags. Resource packages gained a strict identity file; after extraction, identity and required files are verified before the run check.
- Code checks pass: root typecheck, lint (172 pre-existing warnings, 0 errors), architecture (0 violations); desktop E2E typecheck, fixture check; affected engineering tests 22/22; changed-file format, diff and competitor-word checks. No CLI implementation was modified.
- Local macOS arm64, App 3.16.3, small package `fixture-26.8.1-darwin-arm64`, case-local provider replay:
  `conversation-session/manual-review/pending/conversation-session-preinstalled-tools-tracer.test.ts` 1/1 PASS。
  final run: `desktop-e2e-20261027175206891-p81034-fbbc8b3e0d94dd19`; first functional green run: `desktop-e2e-20261027174506015-p74530-97c74eb69710362c`.
- External assertions: the entry immediately follows Resource Manager, no proactive Toast, chatting during download and closing the dialog do not block; phase progress has no fabricated ARIA percentage; legal symlinks and executable permissions are preserved; workspace switch and restart both reuse; the run check executes only once. In the second run, after deliberately clearing the isolated install, cold-starting and killing the download process, the replacement process restored the not-installed state, total HTTP requests stayed 2, and the record was absent with staging empty.
- Runtime logs keep resource identity, operation IDs, the four phases and process lifecycle; both cold restarts and the final exit went through the existing whole-process exit barrier. Screenshots cover preparation, checking, ready and crash recovery; the Chinese dark-mode state and layout were reviewed manually. Evidence was saved to the local coordination directory's `evidence-ticket03/green-final` and will not be lost with implementation worktree cleanup.
- The red comparison run `desktop-e2e-20261027172022181-p55089-459b94b26e423577` failed on the missing menu entry. The controlled run check once released before the actual child-process request; it was changed to wait for the server to receive the check request, with HTTP timing saved, adding no product timeout logic.
- The candidate stays pending manual review, not promoted, not counted in formal coverage. The full toggle/operation and language/theme/small-window/remote-hint matrix is accepted by 04; the network-failure matrix by 05, deletion and old-version cleanup by 06. Real LibreOffice, fonts, real CDN and other operating systems are unverified; this ticket's small package cannot replace 09/11/12's resource acceptance.

### 2026-10-28 — Review Reopened: Initialization Failure Blocks Local Host

- The first implementation `825e9550b0f` and the successful-candidate replay record above are kept; this ticket was set back to `in-progress` for a newly confirmed P1, and replaying the original healthy directory cannot represent this anomaly passing.
- Code chain: Main waits for `preinstalledToolsStartup` before creating the first Local Host; the bridge only settles after receiving `initialized`; if a worker's initialization file operation fails it exits, and the bridge immediately spawns a new worker. On persistent failure the wait never ends and processes are created repeatedly.
- The bounded probe used the real `PreinstalledToolsInstallation.initialize()`, real filesystem conflicts and the actual bridge source; only the Electron child-process lifecycle came from a fixture. With an empty catalog and the publish root path being a plain file, three consecutive EEXISTs were seen, four forks observed in total, and the initialization Promise still unsettled. This result is not a full desktop fault replay.
- Non-critical old-version / temp-directory cleanup already had captures; root-directory creation, settings reading or unrecoverable old records are a different boundary. The exception cannot simply be swallowed or the barrier directly lifted, or a readable but unrecoverable old-target record may keep being used by the Agent.
- The option raised at review: include the current target identity in the pinned install-record address, keeping the single environment variable, single write owner and atomic publish, so plain-chat startup does not depend on tool initialization success. The option touches 02's path contract, 03's startup boundary and 07's read verification; it was later authorized and completed as recorded above.
- This section keeps the evidence from when it was reopened; the original probe is in the external handoff material `review/startup-probe.log`. This round's full App regression is above; real LibreOffice and CDN are not proven by this fault replay.

### 2026-10-28 — Final Commit Record

- Final integration commit: `8d5b8529d7d9b42db91fedb561f6a330ca54810d`. Static target assembly, Host startup decoupling, owner same-process retry after initialization failure and the helper were committed together; the separate reports for the real red light, core 4/4 and regression 5/5 are kept. The final root checks and 87/87 intersection engineering checks pass.
