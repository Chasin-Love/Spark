# Browser session recent visits

## Scope and ownership

The Desktop built-in Browser and Browser Use share the current session's recent-visits list. Each record holds only `url`, `title`, `faviconUrl`, `lastVisitedAt`. The list is held by the renderer store and stored per scope into the current Desktop window origin's `localStorage`; closing a tab, switching sessions, or unmounting the panel does not clear it, and a full app restart keeps the recent-visits records but does not restore Browser tabs. Records do not enter task snapshots or mobile replay. Regular Web and mobile gain no built-in Browser capability.

Each tab uses the creation-time frozen `workspaceKey` (preferring `workspaceIdentity?.trim() || workspacePath`), `remoteSessionId`, and `sessionId` as its bucket identity. Human Browser uses `ownerTaskId`; Browser Use uses the tab's own `sessionId`; the currently active session must never be read when a navigation completes. A tab with no usable workspace or session identity neither records nor shows recent visits. Lists from different sessions, different remote connections, and different workspaces are never visible to each other; within one session, the user's and the Agent's pages share one list.

## Visit facts

Final URLs are collected only from the `<webview>` main frame's committed navigation events `did-navigate` and `did-navigate-in-page`. Only `http:`, `https:`, and `file:` are accepted; `about:blank`, internal bootstraps, `data:`, subframes, address-bar drafts, navigation intents, and uncommitted downloads or failed requests are not. State sync `onUrlChange` and `loadURL` receipts are not visit events. The first page commit after a guest is budget-restored or auto-recovers from an abnormal exit is not a new visit and does not change ordering; restore suppression must bind an explicit restore target URL and be consumed by the first recordable main-frame commit: it skips only when the target matches; if restoring A redirects and commits B, record B and clear the old target, and later page links, history, or an Agent revisiting A must update ordering and time normally. When a restore target fails, is cancelled, or an active navigation begins, later user/Agent commits of different URLs must still be recorded. With no usable workspace or session identity (including the renderer's reserved encoding `unscoped`), no recent-visits bucket is created or read.

Within one bucket, dedupe is by full URL (path, query, and fragment included); each new visit commit moves the record to the top and refreshes `lastVisitedAt`, keeping at most 20 entries. At most 50 scopes persist; when a new scope exceeds the limit, the oldest bucket is evicted by scope-level latest visit time. Records are stored under standalone `localStorage` keys per the existing full scope key; reads validate scope, URL, time, and metadata. A favicon keeps the page's original value in this run's display state; the persisted copy only accepts HTTP(S) favicon URLs up to 2 KiB, other values written as `null`. So a data/file/overlong favicon can show in the current run but is not restored after restart. One corrupted bucket does not affect other scopes, and unavailable storage does not block the Browser. When a task or session is permanently deleted successfully, all remote scope history of that workspace/session is cleaned; archiving deletes no history. Successfully clearing all browser data deletes all history; clearing cache keeps it. Browser Use cold recovery keeps the main shell's `restoreUrl`, used only as the recognition target for the auto-restore commit, never re-navigated by the renderer; a URL already observed in the same run takes precedence over the cold-recovery snapshot. A late-arriving page title or favicon only supplements the metadata of the matching URL in the current bucket, changing neither time nor order; when in-memory fields are unchanged the store is not updated, and when the normalized persisted record is unchanged `localStorage` is not rewritten. With no title, the URL shows. Closing a page keeps the entry. A recorded URL is submitted as a plain address to the current blank tab's existing `openUrl()`; no recently-closed tab's state is reused.

Each record row ends with its own X delete button. Deletion goes by the current tab's frozen scope and the full URL, immediately updating the existing store and persisted copy; it triggers no navigation, closes no page, changes no other entry's order or time, and does not delete the same URL in other scopes. Deleting the last entry removes that scope's storage key and shows the existing empty hint. A late title or icon cannot revive a deleted record; a later real navigation to that URL still records normally.

```mermaid
flowchart LR
    A["Frozen tab scope<br/>workspace / remote / session"] --> B["Real main-frame navigation commits"]
    B --> C["Recent-visits store<br/>persisted per scope, max 20 entries / scope, max 50 scopes"]
    C --> D["Same-scope blank tab list"]
    D --> E["Click a record: current tab openUrl"]
    E --> B
    D --> H["Click X: delete the URL from the current scope"]
    H --> C
    F["Title / icon updates"] --> C
    G["Restore, failures, subframes, address drafts"] -. no visit produced .-> B
```

## Blank-page layout sketch

```text
┌──────────────────────────────────────────────────────────────────┐
│ ←  →  ⟳   [URL input                                  ]  ⋯     │
├──────────────────────────────────────────────────────────────────┤
│                                                                  │
│                 ┌────────────────────────────┐                   │
│                 │       Recent visits        │                   │
│                 │────────────────────────────│                   │
│                 │ 🌐 Page title     Today 14:32│                  │
│                 │    https://example.com/... │                   │
│                 │ 🌐 Another page Yesterday 09:18│                │
│                 │    file:///path/to/page... │                   │
│                 └────────────────────────────┘                   │
│                                                                  │
└──────────────────────────────────────────────────────────────────┘
```

With records, the "Recent visits" title and record list form one compact content block, horizontally centered in the Browser viewport with the block's center at about 40% of viewport height; content width is constrained, and when it exceeds the visible height the block scrolls internally, the title centered and record rows left-aligned. Site icon, title, full URL, and localized visit time stay clearly readable; the list scrolls, items activate by mouse and keyboard, and in narrow panels the URL truncates while the full address stays readable. With no records, the current Globe icon and enter-a-URL hint stay. Typing without pressing Enter keeps the list visible; loading, navigation errors, and guest crashes keep their existing states. The `<webview>`'s parent hierarchy and deferred-creation semantics stay stable. Light/dark themes and Chinese/English text stretching are respected.

## Acceptance scenarios

| ID     | Action                                                                   | Assertion                                                                                                                                           |
| ------ | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| BRV-01 | After A navigates a page, open a blank tab, switch to B and open a blank tab | A shows records, B does not; two sessions of the same workspace do not mix                                                                         |
| BRV-02 | After switching from A to B, A's background guest finishes navigating      | The record still belongs to A and does not steal B's UI                                                                                             |
| BRV-03 | Revisit the same URL, with late title and icon                             | The URL keeps one entry, moved to top; metadata updates change neither visit time nor order; max 20 entries                                         |
| BRV-04 | Close a visited tab, open a new blank tab, click a record                  | The list persists; the current tab lazily creates its only guest and navigates to that URL                                                          |
| BRV-05 | Address drafts, `about:blank`, failed/download navigations, subframe commits | No invalid visit records; the original blank hint and error/loading states do not regress                                                           |
| BRV-06 | Successfully restore an existing page; after restoring A redirects and commits B, a page link revisits A | Directly restored A is not pinned; redirected B is recorded and ends the old suppression, and a later real A is pinned; failed restores and Agent navigation still await independent acceptance |
| BRV-07 | Narrow panel, light/dark, keyboard Tab/Enter, Chinese/English              | Icon, title, URL, and visit time readable; focus and list scrolling work                                                                            |
| BRV-08 | A human tab and an Agent Browser Use tab in the same session; different remote identities on the same path | The former share the list, the latter are strictly isolated; mobile and Web gain no Browser state                                                   |
| BRV-09 | After visiting pages, fully restart the App, then open a blank tab of the same scope | Recent visits persist; Browser tabs and guests do not restore                                                                                       |
| BRV-10 | Clear cache, then clear all browser data, in sequence                      | Clearing cache keeps recent visits; after a successful clear-all, recent visits vanish                                                              |
| BRV-11 | Archive a session with recent visits, then permanently delete it           | History survives archiving; after the permanent delete succeeds, that workspace/session's history keys are deleted and other sessions keep theirs   |
| BRV-12 | Exceed the scope limit, or a page returns a large data/non-HTTP(S) favicon; duplicate identical metadata | Scope count stays within 50 with oldest buckets evicted; favicon capped at 2 KiB HTTP(S); duplicate metadata triggers no storage write              |
| BRV-13 | The page emits a data favicon only after the title completes; the same favicon is emitted again, then a full restart | This run's list shows the page icon, the persisted favicon is `null` with no duplicate write; the icon does not restore after restart; file/overlong HTTP(S) favicons likewise stay memory-only |
| BRV-14 | Click one entry's X, switch to a session containing the same URL, fully restart, then delete the last entry via keyboard | Deletion creates no guest or navigation; other records' order and other sessions are unchanged; deleted items do not restore after restart; deleting the last entry shows the empty hint and removes the scope key; X has a localized hint and accessible name |

Desktop E2E candidates go into `manual-review/pending` first and must not count as formal regression coverage before human review and promotion.
