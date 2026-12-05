# Runtime Reclamation on Project Removal and App Exit

## Current Acceptance Contract (User-Confirmed 2026-10-18)

Removing a project soft-deletes the project container and removes the sidebar entry; session content and the execution directory are kept, and immediately releasing that directory's Agent is not required. WRL01 first establishes a real session, removes the project, then keeps checking the original session's content; after quitting the app it waits until this run's Main/Host/Agent active processes reach zero (excluding zombie records that exited but have not been reclaimed by ChromeDriver), then renames and deletes the test directory in one shot. Repeated renames, added delays or ending the session early to turn directory occupation into a pass are not allowed.

The formal isolated replay must also register the title bypass after the first run. The 2026-10-19 first round passed the UI/exit assertions, but the packet capture still recorded a title-request Missing Fixture; after completing this case's non-streaming title response it was replayed, and that round cannot be counted straight as promotion complete.

```text
session established → project container removed → original session content still readable
                         → app exit → process-tree exit barrier → directory rename/delete
```

The following is the historical design of the old "Remove Workspace" entry. That entry is retired, and its requirements to stop tasks and immediately reclaim the Agent on removal no longer apply to WRL01. Windows reserved device-name rules are unrelated to this change and remain in place.

## Background

Windows treats a process's current working directory and open file handles as directory occupation. After the user removes a project in the Spark sidebar and quits the app, if the Agent, terminal, file watchers or remote runtime for that project are still not released, the project directory may still be impossible to delete or rename.

Another Windows compatibility risk is reserved device-name files. Names like `nul`, `con`, `aux`, `com1` and `lpt1` are not ordinary filenames in Windows Win32 path resolution; once such a file exists inside a project, the user's later attempts to delete or rename the project directory in Explorer or ordinary PowerShell commands may hit "Invalid MS-DOS function".

## Problem

"Remove project" is a workspace lifecycle action, not just a UI entry removal. The old behavior only closed tabs and invalidated the task cache:

```text
click project removal in the sidebar
  -> closeTab(tab.id)
  -> invalidateTaskQueryCacheByScopes(...)
```

This makes the project disappear from the sidebar, but does not guarantee that the workspace's prewarmed Agent or runtime in the host is released. `useWorkspaceShellLifecycle` only does best-effort reclamation of unused prewarmed state when the App workspace component unmounts, and cannot cover the direct sidebar project-removal entry.

The old behavior also does not warn before removal that the workspace still has a running chat/runtime. The user could unknowingly remove a conversation still in `creating`, `restoring` or `streaming`.

## Target Behavior

When a project is removed from the sidebar, running chats/runtimes must be checked first, then workspace runtime release triggered:

```text
click project removal in the sidebar
  -> read the current workspace's task runtime state
  -> if a creating/restoring/streaming task or draft runtime exists
       -> confirm: removal will stop this project's running conversations/Agent
       -> user cancels: do not remove
       -> user confirms: continue
  -> closeTab(tab.id)
  -> sparkTaskService.releaseWorkspacePreparation({ workspacePath, workspaceIdentity?, provider })
       -> sparkAgentService.disposeWorkspace(...)
       -> sparkAgentProcessManager.disposeWorkspace(...)
       -> Windows taskkill /T /F to clean the Agent child-process tree
  -> invalidateTaskQueryCacheByScopes(...)
  -> asynchronously do a light scan for Windows reserved device-name files and warn of the risk
```

Constraints:

- The running chat/runtime check only reads Spark's current workspace UI/runtime state, does not scan the disk, and may block removal synchronously.
- When a running chat/runtime exists, removal may only continue after user confirmation.
- Runtime release is best-effort and does not block the UI from removing the project.
- `workspaceIdentity` must be passed, to avoid confusing a remote workspace with a local workspace at the same path.
- Release failure only logs; the already-removed project must not be shown again.
- No archiving, no deleting task history; removing a project only removes the entry and runtime occupation.
- The Windows reserved device-name check is not a diagnosis of user-system deletion failure, and does not promise the project is deletable; it only gives a light risk warning for common project files Spark/Agent may touch.
- The Windows reserved device-name check runs asynchronously and does not block the project being removed from the sidebar.
- By default it skips high-cost, low-relevance directories such as `.git`, `node_modules`, `dist`, `build`, `.next`, `out`, `coverage`, `.cache`, `.turbo` and `.vite`.
- The Windows reserved device-name check needs a limit: finding the first few risky paths is enough to warn, and scan failure only logs.
- The realtime boundaries of Desktop `desktop-continuous` and phone remote-control `web-remote-replayable` are unchanged; this fix only calls the existing workspace-scoped release API and adds no replay/snapshot behavior.

## Windows Reserved Device-Name Rules

Risk is judged per path segment:

```text
filename segment
  -> strip trailing spaces and dots
  -> take the basename before the extension
  -> uppercase it
  -> match reserved device names
```

First version covers:

```text
CON
PRN
AUX
NUL
COM1 ~ COM9
LPT1 ~ LPT9
```

Example risky files:

```text
nul
NUL
nul.txt
con.md
aux.log
COM1.json
LPT1.tmp
```

## Acceptance

- Removing a local workspace calls `releaseWorkspacePreparation({ workspacePath, provider })`.
- Removing a remote workspace calls `releaseWorkspacePreparation({ workspacePath, workspaceIdentity, provider })`.
- On release failure the project is still removed from the sidebar, and the error is recorded through the UI logger.
- When the workspace has a running task/draft runtime, clicking remove first shows a confirmation.
- When the user cancels the running confirmation, no tab is closed, no runtime is released, and the task cache is not invalidated.
- When the user confirms the running confirmation, it continues to close tabs, release the runtime and invalidate the task cache.
- When Windows reserved device-name files like `nul` / `con.md` / `COM1.json` are discovered asynchronously after removal, a toast warns of the risk.
- The Windows reserved device-name scan skips high-cost directories by default, and failure does not affect the removal flow.

2026-10-18 WRL01 runtime forensics: after the window, Host and Agent had exited, Main showed as `Z <defunct>` in `ps` until ChromeDriver deleted the session and the PID was reclaimed. It no longer holds directory handles and cannot be counted as the app still running via `kill(pid, 0)`. The E2E confirms no active member from the actual process list, then renames and deletes the directory in one shot; it does not DELETE the session early or force-kill the app as exit evidence.

WRL01 re-verification: `pending-promotion-contract-release-state-1-1-20261016-02001f1247` 1/1 PASS. Real first run, original session readable after project soft-delete, no active processes, one-shot rename and delete all pass; this is macOS evidence, and Windows directory-handle behavior still needs native Windows verification.
