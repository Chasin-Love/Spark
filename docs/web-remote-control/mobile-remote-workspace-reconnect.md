# Mobile Remote Workspace Reconnect

The mobile Web remote control workspace list keeps the SSH remote projects from the desktop's current window, even after a project disconnects. A disconnected item shows state via `connectionState: "disconnected"` and optional `lastConnectionError`, but no workspace bridge is created for it.

Reconnect is triggered by the mobile side sending a `workspace-reconnect-request` app payload to desktop main, which then calls the desktop's existing remote workspace reconnect flow through renderer IPC. The renderer stays the sole owner of the SSH connection, credentials and tab state; mobile only triggers the reconnect and refreshes the list.

A disconnected remote workspace cannot open or create tasks before reconnecting. After a successful reconnect, the next workspace list brings back a new `remoteSessionId`, and only then can mobile create a bridge into chat. The workspace row on the home-only page is this entry: clicking a disconnected row reconnects; once it succeeds the row becomes openable, and clicking it again builds the bridge.

RDUX-08: when a remote Source already in chat disconnects, the mobile side immediately unregisters the dead bridge's services and closes the workspace RPC/send gate; it keeps the current Root and the existing session owner's read-only content and drafts, showing a disconnect banner. It must not swap a session still being viewed for a home-only Root, nor add a snapshot cache. A workspace that is offline on first entry and holds no session yet still uses the home-only page.

After tapping in-place reconnect, mobile still sends the existing `workspace-reconnect-request`; on success, if the target is still the current workspace, it rebuilds the bridge and restores the same task, and drafts are not auto-submitted. List reconnects of other workspaces do not preempt the current session.

```text
Source disconnects → workspace-bridge-error → unregister services → current session read-only + send blocked
                                      └→ bootstrap confirms project offline → keep current Root
Mobile in-place reconnect → Desktop existing owner → new bridge → replayable snapshot → same task
```

After entering chat, the message stream still restores under mobile remote control's replayable semantics:

- The mobile bridge attaches to the remote session host already present on desktop; it creates no new SSH/WSL/Docker session.
- After a disconnect-reconnect, restore the bridge first, then align the current task via the task snapshot.
- `runtime.streamWatermark` decides whether the snapshot covers the replayable stream gap.
- `pendingPermissions`, `pendingElicitations` and `pendingCommands` restore with the snapshot, so permissions, askUserQuestion prompts or an accepted send queue do not live only in the mobile page's memory.
