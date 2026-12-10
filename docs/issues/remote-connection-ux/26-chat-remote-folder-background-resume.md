# 26: Explicitly Continue Directory Selection After Background Connection Completes

Status: done

**Parent:** [#21 — Must Choose a Remote Folder After Chat Connection and Enter the Project](21-chat-settings-round-trip.md)

**What to build:** after a user starts a remote connection from chat and chooses to continue in the background, they can keep working on other pages. Connection completion only notifies; when the user explicitly continues and the original intent is still valid, show the folder selection of the same target device, then enter the project and send manually. An expired or repeated continue must not steal navigation, repeat operations or affect other tasks.

**Blocked by:**

- [#23 — Choosing a Folder and Entering the Only Matching Existing Project](23-chat-remote-folder-existing-project.md): provides the reusable chat directory flow, original-intent validation, send constraints and project-entry capability.

**Spec coverage:** RDUX21-18; the background-continuation branches of RDUX21-03, RDUX21-12–13, RDUX21-15–16, RDUX21-19–20. RDUX21-22–24 are verified along this ticket path.

```mermaid
flowchart TD
    A[connect from chat] --> B[continue in background]
    B --> C[user stays on the current page]
    B --> D[connection completes; only a notification shows]
    D -->|explicit continue with the original intent valid| E[folder selection of the target device]
    E --> F[reuse the common project-entry flow]
    D -->|original intent invalid or repeated continue| C
    E -->|cancel the whole flow| G[restore the still-valid original chat goal]
```

## Acceptance criteria

- [x] Reuse the completed background connection lifecycle and single operation owner. Background continuation only collapses the interaction; the settings device card / unfinished item still show the progress and state of the same request, without building another connection or a separate recovery flow.
- [x] After the user leaves settings or switches to another chat, background success does not pop directory selection, switch device or project, change the current draft, or impose a global send restriction on unrelated chats.
- [x] Before an explicit continue, re-verify the original chat intent, request identity, actual Source and current connection state; when valid, enter the directory selection flow of #23, still requiring the user to confirm the directory every time, never skipping because of a recent/only project or online reuse.
- [x] After directory confirmation, reuse the common project-result handoff, workspace preparation and send rules; use the only existing project to fully prove "background connection → explicit continue → choose directory → enter project → remote first submission", never counting merely opening the dialog as done.
- [x] When the original draft is abandoned, the request cancelled or replaced, or the membership invalid, a late success and an old continue action do not revive the old page or overwrite the new target. A repeated continue consumes the same valid completion action only once, without reconnecting, re-registering or resubmitting a message.
- [x] On background failure, needed credential/install confirmation or the Source disconnecting before continue, follow the original error and explicit handling entries; no fake success, no automatic switch to local, no forced popup interrupting the user.
- [x] Cancelling the directory/project selection after continuing revokes this remote switch per the common rules, restoring the still-valid original target and showing its ownership. Cancelling a background operation while the user is still on another page does not steal back to the original chat.
- [x] Cancel only cleans up the exclusive temporary resources of this round; the connected device and sessions shared with other projects stay usable. An invalid or repeated continue must not clean up shared resources by mistake.
- [x] Device adding from the settings source stays in device management; the project form round-trip and the explicit original-project reconnect keep their own completion intents, not taken over by the mandatory directory rule of chat.
- [x] Complete the full background E2E with the real chat entry, writing the test before the implementation; use the existing UI/service ports to cover late failure, expired results, repeated continue and shared-resource boundaries, adding no timed polling or compensating jumps.
- [x] Notification, continue action and directory selection are usable by focus, keyboard, Chinese/English, light/dark themes and narrow windows; each connection type and platform is recorded as actually executed. Web/phone keep using the existing Host and replayable boundaries, adding no phone connection owner.

## Verification

- Reuse the real entries of background connection candidates and chat device round-trips, verifying results with the current page, original draft, real project/task identity and first-message target.
- Cover separately: background completion while still on the original draft, after switching to another chat, with the original intent expired, and repeated continue; a normal background completion only notifies, and only an explicit resume enters the visible directory flow.
- Re-verify the existing behavior of the ordinary settings entry resuming the same background operation, avoiding verifying only the new notification button while missing the original continue entry.
- Complete typecheck, lint, architecture gates, affected unit tests, this ticket Desktop E2E and applicable shared UI regression; sync cases and coverage evidence. Insufficient environments are listed explicitly, and candidate review status does not change automatically.

## Scope and handoff

- Does not depend on #24 or #25: this ticket delivers the continuation from background to the common directory entry, verified end to end along the existing-project path of #23. After the other tickets complete, the same common dispatch is used, without copying a multi-project selector or creation form.
- [#22 — Background Connection and Explicit Resume](22-background-connection-and-explicit-resume.md) is the completed behavior basis, not a new blocker; this ticket only updates the target after a chat-sourced continue and the corresponding evidence.
- No change to the background connection state machine, authentication, installation, task message queue or cross-device draft migration; do not modify or close the parent Issue.

## Implementation notes

- The connection lifecycle is still solely owned by `remote-connection-flow`. Root notifies the original return owner of connection visibility; when the chat collapses, the original draft submission restriction is lifted, and after an explicit continue delivers the actual Source, it enters the common directory flow and re-restricts submission. The completion callback synchronously marks the return intent as checking, marking it consumed only after successful delivery; existing membership is re-verified through readDirectory; after the await, the original draft and tab identity are re-read, and replacing the entry invalidates old returns. Verified membership is passed to the directory flow, and a removal must not be treated as first registration in the mounting gap.
- Test seams: the existing Composer UI return port, the real connection flow hook, and the real chat→SSH→directory→project→first-submission chain of the background candidate.

```mermaid
sequenceDiagram
    participant Chat as original chat owner
    participant Root as return-intent owner
    participant Flow as connection owner
    participant Host as original Host membership
    Flow->>Root: collapse the connection layer
    Root->>Chat: onVisibilityChange(false)
    Note over Chat: lift the original draft submission gate
    Flow->>Flow: background completes; notify only
    Flow->>Flow: user continues; verify Source online and request generation
    Flow->>Root: actual Source completion result
    Root->>Root: synchronously checking, preventing repeated continue; delivered after delivery
    Root->>Chat: canFinish(result)
    Chat->>Host: readDirectory, checking the original membership
    Host-->>Chat: current authoritative membership
    Chat-->>Root: current intent and valid membership
    Root->>Root: re-read tab and original chat identity
    Root->>Chat: return to the original owner, open the common directory selection
    Note over Chat: inherit the original membership; sending forbidden until directory/project preparation completes
```

## Evidence (2026-10-14)

- UI red-green: the assertion that sending stays forbidden after background collapse fails first; the eligibility assertions of membership removal / regeneration / late draft fail first. After completion, 21 Composer items pass; after merging #24, 128 items across Composer, project selection and connection flow pass. The existing flow port regression covers repeated continue, late failure after cancel/replace, Source offline before continue, and shared attachment not being cancelled.
- Real Desktop E2E: `desktop-e2e-20261014054619416-p77568-1b2f973228b64db0`, background candidate 1/1 PASS (61 seconds). Covers SSH background collapse lifting the original draft gate, completion notifying only, explicit continue from the settings card and the notification, mandatory directory, cancel keeping the original body attachments and online Source, continue invalid after the original draft is abandoned, and the only-project first submission; also keeps the settings / project form / existing project directory entries, background auth failure and Docker transport regression.
- `background-remote-first-submission.json` verifies the actual Host, project ID, task, cwd, workspaceIdentity; after the first submission the local task list did not grow, the remote project count did not grow, and the local entry is a single item. 7 screenshots checked, including the completion notification, directories, Chinese/English light/dark 480px settings states and Docker completion.
- The first three rounds localized respectively to: inconsistent dev-archive hash of the fixture of this task, the old candidate not handling the newly added remote introduction, and the test re-adding an already kept attachment. All fixed test preconditions/assertions without changing connection product semantics, and without deleting the Source or business database; the failure evidence of each round is kept. The third round passed the remote first submission, and the final whole round follows the PASS above.
- `pnpm typecheck`, Desktop `typecheck:e2e`, lint (209 pre-existing warnings, no error), architecture gate and fixture validation passed. `test:unit:affected --base 833e6dcb4b` officially selected 607/2615 files: the first round passed 597 files, 10 files failed on the missing Electron path of the standalone worktree; after completing the local dependency path only those 10 files were rerun, 160 tests all passed. Full UT not run.
- Real-machine scope is macOS Desktop and the SSH, Docker transports of the Linux arm64 exclusive to this task; Windows/Linux Desktop, WSL or a physical phone did not run. Web/phone gained no new owner, keeping the existing capability gates and shared-host/replayable seams; the integrated shared-phone regression is recorded by the parent task. Candidates stay pending, not auto-promoted or admitted into CI.

## Review Fix: Completion-Eligibility Read Failure

A membership read failure is separated from explicit invalidation: Root keeps the same return intent, restores its retry eligibility, and the connection flow waits for the completion callback. An IO failure follows the actual reason of the connection error UI, explicit retry and cancel; a foreground request still forbids sending, and without a chosen directory and without cancel it cannot submit to the original target. Cancel revokes the in-flight eligibility result, and the background still lifts the original chat gate through the existing visibility notification.

```text
connection flow completes → Root checking → canFinish
                     │ success and foreground → delivered → folder selection
                     │ IO failure → keep owner → original flow error/retry/cancel
                     │ collapse while waiting → flow keeps the background completion → explicit continue
                     └ explicit cancel → revoke the return reference → a late result has no right to navigate
```

- Review TDD: a completion-eligibility IO rejection previously closed early with no error; a rejection when collapsing again after a background explicit continue previously requested reopening the popup. Both were kept RED; finally the connection flow passed 103/103 tests, also covering late success/failure after cancel-while-waiting, explicit continue after collapse-while-waiting, and repeated continue.
- Real fault regression and background regression 2/2 PASS: `desktop-e2e-20261014062429307-p3874-62dc81c125bcbc6d`. The existing RPC port made the eligibility read of the existing Host fail, checking the original reason is expandable, button/Enter/form do not submit to the original local, a late result after explicit cancel-while-waiting does not pop directories, retry enters directories, and cancel restores the original draft; then the real remote first submission was verified. The original background candidate keeps covering SSH/Docker and the settings/project completion intents. `membership-read-failure.png` reviewed.
- The first-round fault and remote first submission passed, but the later menu click was covered by the hover overlay of the existing project identity; the test follows the existing Escape interaction to close the overlay first, and the final whole round follows the PASS above, without changing the product hover behavior.
- Final root typecheck, lint (209 pre-existing warnings, 0 error), architecture (0 violation), fixture, format and diff checks passed. From the task start `--base 833e6dcb4b`, the affected-test selection chose 615 files, 6965 passed / 1 pre-existing skip; later only the background re-collapse rejection regression was added and that condition fixed, with affected flow files finally 103/103 passing, without rerunning the other 614 already-passing files.
