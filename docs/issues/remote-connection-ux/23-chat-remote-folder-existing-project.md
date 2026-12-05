# 23: Pick a folder and enter the uniquely matching existing project

Status: done

**Parent:** [#21 — Chat must pick a remote folder after connecting and enter the project](21-chat-settings-round-trip.md)

**What to build:** after connecting a remote device from the chat new-task draft, the user picks a folder on the target device every time. When the confirmed folder belongs to exactly one existing project, enter that project's new-task draft and send the first message on the remote side. Before selection and preparation finish, nothing may be sent to the original target; canceling the whole switch restores and clearly shows the original chat target.

**Blocked by:** None (can start immediately).

**Spec coverage:** RDUX21-01-05, RDUX21-08-13, RDUX21-15-16, RDUX21-19-20; RDUX21-14's folder and nesting levels, RDUX21-21's read-only compatibility for existing projects. RDUX21-22-24 are verified along this ticket's path.

```mermaid
flowchart TD
    A[chat new-task draft] --> B[connect or reuse a remote device]
    B --> C[folder selection must be shown]
    C --> D[user confirms a folder and reads that device's projects]
    D -->|unique match| E[keep the original project identity and prepare the workspace]
    E --> F[enter the project's new draft; user sends manually]
    C -->|cancel or close| G[restore and show the original chat target]
    D -->|read or validation failure| H[show the reason; retry or cancel allowed]
    E -->|preparation failure| H
    H -->|cancel| G
```

## Acceptance criteria

- [x] The home no-project draft, an existing local project draft, and an existing remote project draft all enter the same flow from the real chat project menu; the old "return to the original chat, only showing create project on this device" is no longer a success endpoint.
- [x] Folder selection is shown after every successful connection or reuse of an online device; it never auto-opens even when the device has only one project, has a recent project, or the original draft already has a project. Path input, jump, folder browsing, and hidden-folder controls reuse existing capabilities, with the target device and path clearly visible.
- [x] After the folder is confirmed, existing, undeleted projects are matched by the actual Source/Host and the exact fixed root; the local filesystem, display names, parent folders, path prefixes, or a same-named path on another device never substitute for the remote judgment.
- [x] On a unique match, the real project ID, root, and historical task ownership are kept; after the necessary entry registration and target workspace preparation, that project's new-task draft opens; the flow must not just refresh the list, nor auto-open any historical session.
- [x] While this foreground switch is unfinished or canceled, the originating draft's send button, Enter, and other existing submission entries cannot submit messages to the old target. Completing preparation only restores normal sending, never auto-submits; the first manual send's actual Host, project, and execution folder are all the selected remote.
- [x] Invalid paths, non-folders, no permission, project read failures, folders becoming invalid after confirmation, and disconnects during preparation all show the actual reason and allow retry or cancel; a failure never counts as zero matches, never creates a substitute project, and never switches back to local sending.
- [x] Canceling, closing, or pressing Escape on the top-level folder selection undoes this remote switch, restoring the still-valid original target, original draft, and a sensible focus, with the target clearly shown. A nested dropdown only closes its own layer first; "pick later" must not leave a sendable remote no-project state.
- [x] Canceling before or during connection, with the original target being local no-project / local project / remote project, all return correctly. After an explicit cancel, the local no-project chat stays usable.
- [x] Only this switch's exclusive temporary attachment is released; the established device connection, device records, and other projects' shared sessions are kept. Repeated confirmations or repeated registrations add no duplicate entries.
- [x] After switching drafts, replacing the connection request, canceling, member removal, or unmount, late connection, folder, project-read, and workspace-preparation results cannot reopen the old UI, override the new target, or release shared resources; request identity and owner are reused, never relying on timeout synchronization.
- [x] Adding a device from settings, reconnecting the original project, and continuing existing tasks keep their original completion rules; read-only old remotes keep using existing projects. Plain Web / phone show no entries beyond the shell's capabilities, and the existing Host and continuous / replayable boundaries are unchanged.
- [x] E2E was added from the real menu, first proving the original no-project path wrongly submitted to local, then implementing the fix; tests verify the actual first message's ownership, project count, and historical identity, never merely asserting button styles or local callbacks.
- [x] This ticket's completion covers Chinese and English, dark and light themes, long paths, narrow windows, and keyboard verification; SSH / WSL / Docker and operating systems are recorded by actual support and execution scope, never substituting narrow desktop for phone evidence.

## Verification

- The main seam reuses the existing chat-device round-trip Desktop E2E with a real remote connection and project data; a successful switch uses an empty draft, while cancel / failure use an original draft with content to verify preservation.
- The reused existing-remote-project scenario verifies that repeat opens, the same path on different devices, same-name prefixes, and parent folders do not mis-match. Existing UI / service ports control late results and preparation failures; no test-only product API is added.
- Draft warm-up may already have created a runtime, so the assertion must be "that message was not submitted to the original local target", never replaced by "no local runtime was started".
- Typecheck, lint, architecture gates, affected unit tests, this ticket's Desktop E2E, and applicable shared UI regressions are done, with scenario and coverage evidence updated. Candidates keep the existing review process; missing environments are recorded honestly, never inheriting the parent ticket's old PASS.

## Scope and handoff

- If the completion handoff needs tidying, first make the existing intent deliver the actual device, folder, and project results within this ticket, then connect the full user path; no second draft, connection owner, database migration, or broad framework is added.
- [#24](24-chat-remote-folder-project-choice.md), [#25](25-chat-remote-folder-create-project.md), and [#26](26-chat-remote-folder-background-resume.md) take over multiple matches, zero matches, and background continuation respectively. What hands over to them is the same folder-confirmation result, valid request ownership, sending constraints, cancellation, and project-entry capability; no second connection / sending chain is copied.
- Multiple matches and zero matches are not completed features of this ticket; during the handoff they must stay un-sendable, re-selectable, or cancelable, never auto-picking or temporarily creating projects to fill later tickets. The parent spec completes only when all four tickets complete.
- Cross-device draft / attachment migration and conflict handling follow existing behavior and are not implemented in this ticket. The parent Issue is not modified or closed; this ticket only records its own implementation and verification status.

## Implementation conventions

The chat menu owns this switch's intent and folder selection; Root keeps owning the connection and workspace preparation. The Composer only receives the menu's submission-blocking projection and never copies the draft. `CreateTaskOptions` gains a renderer-internal validity and failure-callback seam: Root re-validates the originating intent before preparation and navigation, and errors handed back to the folder flow can still be retried. Device membership is checked through membership; project matching reads the target Host's authoritative list using the fixed root's exact path, never calling local path rules.

```text
chat intent → connect → folder confirmation → authoritative project matching → register entry → Root preparation → new project draft
   │                  │              │               │
   └─cancel/switch draft───┴─old results invalid─┴─cannot navigate──┘
```

### #23 implementation and verification (2026-10-14)

- Candidate `packages/desktop/test/e2e/conversation-session/remote/navigation/conversation-session-chat-remote-folder.test.ts`: the real chat menu, SSH connection and online reuse, no-project / remote project draft cancel, required folder selection, button / Enter / form submission blocking, invalid long-path errors, unique-project first send, re-picking the folder keeping the project and historical task identity, and no duplicate entry registration.
- Updated `packages/desktop/test/e2e/conversation-session/remote/navigation/conversation-session-chat-device-return.test.ts`: local project draft's connection-failure retry, canceling before and after connection, body / attachment / original task ownership, and the folder dialog and focus across Chinese/English × dark/light × 1440 / 480px.
- Real RED `desktop-e2e-20261014044755117-p28723-fd57f544f073042f`: `old-local-submission.json` proves the old flow submitted that message to the local no-project task after connecting. GREEN `desktop-e2e-20261014050039448-p42395-acef074fec4b900a`: both candidates 2/2 passed, with the remote first send's Host / project / task / cwd / identity are in `remote-first-submission.json`; the representative screenshots were reviewed.
- UI / service port regressions cover different Hosts, parent folders, prefixes, and deleted projects not mis-matching; list errors and preparation failures never lift the gate; late results after cancel and stale requests before the Store commits to React rendering are invalidated; membership and project are re-verified before the attachment binds, with failures only releasing exclusive resources. Read-only folder browsing on old remotes keeps going through the remote file service, and Windows path rules are decided by the remote platform.
- Real-machine scope: macOS client → Linux arm64 over real SSH. Docker served this round as an exclusive SSH fixture and does not count as Docker transport acceptance; WSL / Windows / Linux clients and physical phones were not run. The shared Web / phone shell capability gate keeps UI regressions, and the integrated shared phone regression is recorded by the parent task.
- Multi-project selection, zero-item creation / recovery, and explicit background continuation are taken over by #24 / #25 / #26 respectively. Candidates remain pending, never claiming manual review, formal, or CI admission.

- Required code checks: `pnpm typecheck`, `pnpm lint` (209 existing warnings, 0 errors), `pnpm architecture:check --changed` (0 violations), candidate fixture check, and diff and format self-checks passed. Affected scope is 607/2615 files: 606 files passed first; the new submit/render-gap assertion failed in in-flight tests with the old component loaded, and after the fix only that file was rerun, 16/16 passed. The merge result is 6841 tests passed and 1 existing skip; the full scope was not expanded.
