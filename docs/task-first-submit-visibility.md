# Draft first submit: task list and detail commit together

## Behavior and rationale

User ruling (2026-09-15): when a draft sends and the success spinner ends, the left side already has that task selected and the right side enters the same task's detail. The existing first-submit lifecycle is reused, adding no protocol ACK field, task state or timeout compensation.

Measurement showed first-submit accepted had returned while initialization and the SessionStart hook were still running. The first-input title event fired before deferred promotion and was filtered by the CLI list publisher; the later summary, though persisted, could still have runtime phase draft and was filtered by the Host. The old sidebar also started a full-tree read on every activity frame and discarded in-flight results, amplifying the delay.

## Owners and ordering

```text
CommandInbox accepts input → existing deferred promotion → publishCurrentSummaryToIndex
                                                ↓
                         task-facts ingestion → tasks-index commit → task_created
                                                ↓
                  ProjectDirectoryProvider accepts readTree with real rows
                                                ↓
               same UI commit: update directory + handleDraftSessionCreated
                                                ↓
                       first-submit Promise resolves, composer ends pending
```

- CLI persistence decides whether something is an uncommitted draft; runtime phase only expresses execution state. Uncommitted prewarm is not published to sessions-index; a committed but not-yet-TurnStarted summary may land in the Host index.
- task-facts stays the CLI fact ingestion entry, and the project Host still owns projectId/pin/archive. After the first summary lands in the store, task_created is published directly, never reading the full session or waiting on model/Hook just to fill a row.
- The shared directory still only accepts real rows from Host readTree. The first-submit callback waits for a full workspaceKey + taskId match, and the directory and original navigation update in the same React commit; no optimistic project row is constructed.
- Directory refresh merges overlapping requests; invalidation notices during an in-flight read append only one more read. The current read may commit, never starved by continuous activity; old results go stale after a service/attachment switch or unmount.
- The accepted callback is only the UI's in-flight completion work, not a second input queue. Read failures report to the caller, and leaving the original pane cancels navigation; neither may auto-resend accepted input. Duplicate notifications never navigate twice or create tasks twice.
- Desktop continuous and phone replayable share this UI/fact chain; the original owner/lease, CommandInbox dedup and replay gap/snapshot restore are kept, and the main/relay or runtime creation paths are unchanged. Remote matching uses workspaceIdentity, carrying the original remoteSessionId.
- No database migration. Existing task sending, fork, history opening, project ownership and ordering strategy are unchanged.

## Acceptance

| Case | scenario/action | must assert | verification layer |
| --- | --- | --- | --- |
| FSV01 | prewarmed draft first submit, initialization produced no further event | promoted summary published before accepted; uncommitted drafts still never enter the list | CLI unit test |
| FSV02 | receiving a persisted phase=draft summary | real task row + task_created; zero readSession/resumeSession; duplicate summaries never create duplicate broadcasts | Host unit test |
| FSV03 | first submit completes with a directory read in flight and continuous invalidation notices | no concurrent stacking, no starvation; directory rows and detail binding commit together; same cwd with a different identity does not match | UI unit test |
| FSV04 | service switch/unmount, directory error | stale responses never navigate, errors are observable, input is never resubmitted | UI unit test |
| FSV05 | real desktop sends a draft | per-frame sampling: the first detail frame already has the sidebar row selected; CLI/Host hold matching facts; without a first submit there is no task row | pending E2E |

Text and attachments share the first-submit callback, keeping the original prewarm and createSession(firstInput) paths respectively. Mobile covers the wiring with shared-component and identity unit tests, real-device regression recorded separately. The codegraph query failed on the missing unresolved_refs table; the blast radius was traced from source, with the graph scan unfinished.

## Verification record (2026-09-15)

- CLI sessions-index: 21/21; Host syncer: 68/68; UI first-submit/identity/cancel/service-generation, directory refresh and stabilization: 9/9; original composer continuity: 8/8.
- Desktop replay `desktop-e2e-20260915132619485-p5768-b01dc2cd458ba130`: global and in-project first submit 2/2. Frame-by-frame recorded 231/49 frames respectively; the first detail frame always showed one new row, visible and selected, while earlier draft frames added 0 rows. Also verified Host projectId/CLI creation time, the real user message, the reply and idle; both main requests and both title requests returned 200.
- `pnpm typecheck`, `pnpm lint` (47 pre-existing warnings, 0 errors), desktop `typecheck:e2e`, bootstrap `typecheck` and this case's `e2e:fixture:check` passed. No phone, Windows or Linux real-device regression was run; these ends' interfaces or transport semantics were unchanged.
- Before and after the change, the architecture gate only had the pre-existing `root/resolveConversationWorkspaceTarget.ts` unmanaged-new-file; this fix added no violation. bootstrap scoped lint's pre-existing 19 max-lines errors (including the existing large gateway file) were not handled.
- The widened gateway run of 93 cases had one pre-existing failure: after Core admission ACK, the old revision retry/file rewind expected stale but got executionFailed. Temporarily removing this fix's gateway change and re-running still failed; the other 92 passed.
- The full case coverage audit is still blocked by the pre-existing 28 pending fixture metadata, the D19/I74/I75 abbreviations and stale generated-doc stats; this case's fixture check passed, not auto-promoted to formal.
- The previous dual-entry run: the global case passed, while the project case re-ran initialization and failed waiting for the default workspace, fixed by clicking the real project new entry; one build hit a shared output directory ENOTEMPTY before the case started. It finally passed by recompiling with the existing KEEP_BUILD_CACHE switch, the runner copying into this round's dedicated app directory; the source build was not skipped.
