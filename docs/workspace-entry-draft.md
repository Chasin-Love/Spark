# Workspace / App entry draft state

## Feature Summary

| Field                 | Value                                                                                                                      |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Change                | app cold start and workspace-level open entries no longer auto-select the last session, only entering an empty draft       |
| User-visible surfaces | Desktop startup restore, opening local/remote workspaces, sidebar workspace rows, system workspace focus                   |
| Existing docs         | `docs/conversation-session-case-catalog.md` TSL、`docs/v4-refactor/06-ui.md`                                               |
| State owners          | tab/workspace activation is held by the tab store; draft/`activeTaskId` by the workspace Zustand bucket; pane/group is renderer-local UI state |
| Out of scope          | explicit clicks on historical sessions, notification/task deep links, session content restore, CLI projection, phone replayable gap/snapshot |

## Clarification Log

| Round | Question                                             | User answer          | Boundary fixed                                   | Follow-up needed |
| ----- | ---------------------------------------------------- | -------------------- | ------------------------------------------------ | ---------------- |
| 1     | Should opening a workspace or launching the app open a session by default? | No, only the draft state is needed | workspace/app-level entries must keep `activeTaskId=null` | no               |
| 2     | During the workspace switch after a remote connects, may the right side go blank before showing the draft? | No; the remote workspace must still be activated, but the right side should go straight into a new conversation | Remote tab activation and the target workspace's `startDraft` must belong to the same commit phase, with no list refresh wedged between them | no |
| 3     | When activating a disconnected remote workspace from the sidebar, what does the right side show while connecting? | The current right-side content stays during connection; after the connection is ready it switches to the remote new conversation | A disconnected tab lacking `remoteSessionId` must not be activated first; tab + draft are committed atomically only after connection, identity and services are ready | no |
| 4     | When opening a disconnected workspace from a remote history entry, does success only update the tab? | No; consistent with the sidebar reconnect, after ready it must enter the target workspace's new conversation | History entries must pass the unified workspace activation callback; the order is fixed as fill in tab → activate the exact identity → `startDraft` → pinned/timeline refresh | no |

## Boundary Decisions

### Default local project unavailable (2026-09-15)

When the local project directory chosen by startup restore does not exist, is not a directory or is inaccessible, the default is the no-project draft under "Tasks",
without making the unavailable project the active workspace. The unavailable project entry and its historical tasks are kept; the project is not deleted and no formal session is created.
The draft keeps using the app-owned cwd returned by `fileService.ensureConversationWorkspace()`, owned as
`projectId=null`、`activeTaskId=null`。

The restore selection is still computed once by `restorePersistedRemoteWorkspaceSessions` and committed to the TabStore:

```text
Main checks the default local directory → unavailableWorkspacePath
Host resolves the no-project cwd → Renderer computes the restore list and active index
  → first frame activates the no-project workspace → existing primary draft / composer
  → active-first then fills in the unavailable entry, keeping the user's current selection
```

It covers both the new `lastActiveWorkspace` and the legacy list restore, and list order does not affect the fallback choice.
When the no-project directory resolution fails, the original error/read-only restore capability is kept, and an unavailable directory is never passed off as a sendable draft.
Valid local directories and explicit historical task navigation keep their existing semantics; a remote same-path does not use the local unavailable marker.
This change only alters desktop startup navigation, not Host/CLI state ownership or the persistence schema, nor the phone shared-host
attachment and `web-remote-replayable` restore boundaries.

Verification: restore function unit tests cover new/legacy versions, ordering, active-first fill-in and the user's new selection; Desktop E2E
asserts after a full restart that the no-project draft accepts input, the unavailable directory still does not exist, and input still works after refresh.

| Boundary         | Decision                                             | Includes                                  | Excludes / prunes               | Source                |
| ---------------- | ---------------------------------------------------- | ----------------------------------------- | ------------------------------- | --------------------- |
| app cold start   | restore the workspace tab, but not the visible session owner | local, SSH/WSL/Docker tabs                | do not delete historical sessions | user                  |
| workspace-level entry | every explicit workspace open/activation enters the draft | folder picker, workspace row, system focus | explicit session/task navigation | user                  |
| renderer reload  | pane restore keeping the current session             | same-renderer refresh, mid-output stream resume | app process cold start          | existing M3 contract  |
| first execution  | a session is created/bound only on the first send or a command that must attach to a session | draft promotion | hidden formal-session creation at startup/open | conversation protocol |
| multi-end        | workspace entry semantics consistent; delivery profile unchanged | desktop continuous, web remote replayable | relay/main holds session state  | architecture          |
| remote connection complete | keep the current right side before ready; after ready, activate the remote tab and immediately switch that workspace's draft ownership | SSH/WSL/Docker/Server first connect and disconnected-tab reuse | activating the `remote-waiting` tab early; `startDraft` only after the pinned/timeline refresh | user |

## Domain Scope And State Owners

| Domain                        | Include?       | Authority / evidence                                                         |
| ----------------------------- | -------------- | ---------------------------------------------------------------------------- |
| Conversation/session behavior | yes            | `activeTaskId`, draft DOM, first `createSession` command                     |
| UI shell / persistence        | yes            | tab activation、pane layout、workbench group、last-session renderer storage  |
| Workspace identity            | yes            | `workspaceKey = workspaceIdentity?.trim() \|\| workspacePath`               |
| Mobile replayable             | representative | only proves the entry does not select a session; snapshot/gap/owner/lease unchanged |
| Provider/runtime/queue        | pruned         | does not change the existing behavior after the first send                   |

```text
app cold launch / open workspace
  -> activate exact workspaceKey
  -> deactivate visible workbench group + reset primary pane (desktop only)
  -> activeTaskId = null
  -> render draft

explicit session/task navigation
  -> activate exact workspaceKey
  -> activeTaskId = target sessionId
  -> optionally restore that session's workbench

draft first send
  -> createSession
  -> bind returned sessionId
  -> subscribe continuous | replayable according to trusted attachment

remote workspace selection / disconnected workspace reconnect
  -> keep current active workspace and conversation while connecting
  -> remote services + workspace identity ready
  -> activate/upsert exact remote workspace tab
  -> startDraft for the same workspaceKey in the same interaction stage
  -> render remote draft without an empty intermediate pane
  -> refresh pinned/timeline task lists as async follow-up
```

## Candidate Combinations And Pruning

| Candidate ID | State                                    | Event                                 | Expected effect                                          | Status   | Notes                                        |
| ------------ | ---------------------------------------- | ------------------------------------- | -------------------------------------------------------- | -------- | -------------------------------------------- |
| WED-01       | persisted workspace + last session       | app cold launch                       | workspace visible, primary draft, no session selected    | accepted | stale pane/group owner cannot override draft |
| WED-02       | workspace has historical sessions        | workspace-level open/activate         | target workspace draft                                   | accepted | exact identity bucket only                   |
| WED-03       | historical session exists                | explicit session click/task deep link | open target session                                      | accepted | not a workspace-only entry                   |
| WED-04       | session is running in current renderer   | renderer reload                       | restore the selected session and continue projection     | accepted | preserves M3 refresh continuity              |
| WED-05       | mobile remote attachment                 | workspace-only switch                 | draft without changing replayable recovery               | accepted | shared-host boundary unchanged               |
| WED-06       | the right side is showing a local or other workspace; the target remote workspace is not connected yet | pick a remote directory, click a disconnected workspace in the sidebar, or open one from a remote history entry | keep the current right side during connection; after services are ready, fill in the tab first, then activate the exact remote workspace, and synchronously enter that workspace's draft before the task list refresh finishes | accepted | never expose a `remote-waiting` active tab; the three entries must reuse the same tab activation and draft owner commit semantics |
| WED-P01      | provider/model/theme/locale combinations | any WED entry                         | same navigation result                                   | pruned   | these dimensions do not own selection        |
| WED-P02      | queue/goal/compact/fork/tool state       | app/workspace entry                   | historical session remains in history, not auto-selected | pruned   | no command is sent to that session           |

## Accepted Cases And Matrix Backfill

| Case ID | Setup                                    | Action                             | Assertions                                                               | Evidence                            | E2E status |
| ------- | ---------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------ | ----------------------------------- | ---------- |
| TSL08   | persisted last-session/group/pane exists | cold launch or workspace-only open | `activeTaskId=null`; one primary draft; no restored session subscription | UI + renderer store + command trace | planned    |
| TSL09   | current renderer shows a running session | reload renderer                    | same session is rebound; projection continues                            | UI + subscription/session id        | planned    |
| TSL10   | draft or another workspace is visible    | click a historical session         | target session opens; exact workspace identity selected                  | UI + renderer store                 | planned    |
| TSL35   | local/other workspace conversation is visible; target remote workspace is disconnected | select a remote directory or click the disconnected workspace | current conversation remains mounted while connecting; after services become ready, exact remote tab and its primary draft become visible before pinned/timeline refresh settles | UI + tab/Zustand ordering + deferred connect/refresh | covered-unit |

The E2E uses startup/navigation fixtures with no provider requests; TSL08 must assert there is no `createSession` conversation command before the first send. TSL09 keeps using a controlled stream to prove reload stream resume, and does not merge app cold start and renderer reload into one equivalence class.
