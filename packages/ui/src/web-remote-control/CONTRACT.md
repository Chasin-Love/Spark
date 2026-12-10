# web-remote-control-ui

Shows desktop remote-control state and device navigation, and forwards OAuth completion events.

Narrow and wide screens share TaskViewReporter, deriving view claims from committed full task navigation, the actual chat surface, and Page Visibility; home, drafts, background, covering, and unmount clear claims. The view Reporter and phone Home/chat state are held by the stable Shell; breakpoint changes only swap layout content; the initial chat intent is not re-executed on breakpoint change. Last navigation position and transient views are separate; no second navigation record is saved, and no task unread is written. Main validates connection and bridge, then hands to the desktop's single writer. Details: [Task list refresh semantics](../../../../docs/task-list-refresh-semantics.md).

The dialog keeps only the UI projection; Main rereads credentials, and the OAuth service is the only truth for auth. Identity comparison must check both workspaceKey and remoteSessionId. The dialog is exposed via index, and the device header and auth hook are separate entries, avoiding pulling in unrelated UI.

Full semantics: [Relay V2 spec](../../../../docs/web-remote-control/relay-v2-pairing.md).
