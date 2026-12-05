# Sidebar and session notices when a project directory is invalid

## Behavior

When a project's configured primary directory is deleted, moved, or becomes a plain file, the project title keeps a dimmed hint, but existing tasks can still be expanded/collapsed with mouse, keyboard, and touch and their historical messages viewed; the inline "new task" and "view files" buttons show a disabled state and cannot create drafts or open the file tree. Only the two buttons' hover tooltip shows: **the project's main folder has been deleted or moved**; the project row and title show no directory-invalid hint on hover or focus. The context menu's new task and all "view files" entries are likewise disabled. Single-root direct entries and multi-root directory menus use the same rules; when the primary directory is invalid, the file tree cannot be opened from the project even if additional directories still exist.

The project stays in the sidebar, the unread dot is kept, and the edit/delete/pin entries remain usable, so the user can edit the source folders. A missing additional directory does not disable the project; zero-root projects can still be created, with the Host assigning a default directory per the existing rules. Existing tasks' cwd, attribution, content, and startup restore policy are unchanged by this feature.

The top "new task" and Cmd/Ctrl+N keep inheriting the current session's or draft's project. When the Host refuses creation, the shared new entry shows the localized reason directly through the existing toast: a missing directory shows "the project's main folder has been deleted or moved", and an inaccessible one shows "the project's main folder is inaccessible". The original task, draft, and project attribution are kept, the directory is not recreated, and no unfiled task is auto-created. Repeated operations still give feedback; retrying after the directory recovers follows the original creation flow. Desktop and mobile shared-host share this rule.

Error feedback follows the new request's `isCurrent()` check; requests superseded by a task switch or later navigation show no late errors. Callers that explicitly provide `onError` remain responsible for their own error display, avoiding duplicate notices. The root cause was that the original failure branch only wrote a `workspaceActionError` nobody displayed; the fix feeds back at the action failure exit, adding no state or effect.

The error text reads `message` from both native `Error` and the plain objects returned by the mobile bridge. Native menu subscriptions update with the new callback, so shortcuts and buttons show the same language after switching languages.

```text
top new / shortcut → inherit current project → Host prepareSession
  ├─ success → original draft navigation
  └─ failure → request still valid → caller onError / shared toast
                      → keep the current page and project attribution
```

## Input-area notice for read-only sessions

After the local workspace directory becomes invalid, old sessions stay read-only per the existing rules and cannot accept input. Opening such a historical session keeps showing the existing internationalized copy in the bottom area where the input box was:

> The workspace directory does not exist or is inaccessible; only historical records can be viewed now. Restart Spark after restoring the directory to continue using it.

The notice reuses the session's bottom dock, matches the content column width, and wraps automatically on narrow screens; it uses theme semantic colors and `role="status"`. The notice has no input, send, close, retry, or relocate buttons. Normal sessions, no-project drafts at startup, and subagent observation views without a workspace-invalid reason do not show it.

The read-only state still belongs to the existing workspace tab owner, and the Shell passes the already localized `workspaceReadOnlyReason` to the corresponding workspace's pane; split panes across workspaces do not inherit another workspace's reason. The component adds no directory probing, state copies, or recovery side effects. Desktop Workbench and the mobile single pane share the notice rendering, but this feature adds no mobile or remote directory-invalid detection.

```text
original startup directory check → tab.availability → App.workspaceReadOnlyReason
  → the corresponding workspace's SessionPane bottom dock shows the reason, and the composer stays unmounted
directory restored with a full restart → the original startup check confirms usable → the notice disappears and the composer returns
```

Modifying project roots does not migrate old sessions' cwd; after the directory recovers, refreshing only the sidebar also does not un-read-only existing tabs. These behaviors are unrelated to this notice and keep following the original rules.

## State and ownership

```text
project list first read / project change / window focus
  → the owning Host ProjectService reads the project snapshot
  → dedup by primary directory, async stat (an outstanding stat for the same path is reused; 30 seconds without return counts as unavailable)
  → VirtualProject.primaryRootStatus read-only projection
  → the sidebar accepts the latest request's result
      available / no field → normal entries
      missing            → title dimmed but expandable; new/view-files forbidden + deleted-or-moved hint
      unavailable        → title dimmed but expandable; new/view-files forbidden + inaccessible hint

title expand → original collapse-preference owner → original task rows and historical message reads (independent of the primary directory existing)
new request → the same Host prepareSession re-checks the primary directory → returns cwd only when usable
```

- `primaryRootStatus` is an optional `available | missing | unavailable`, derived live by the directory's owning Host, never written to SQLite/settings/remote entry caches, and introduces no migration. Old Servers that do not return this field keep the old behavior.
- `ENOENT`, `ENOTDIR`, and a path that exists but is not a directory count as missing; other stat failures are unavailable, never misreporting the directory as deleted.
- The primary directory's stat may never return (e.g. macOS waiting for folder access authorization, an unresponsive network drive), and cannot be canceled (2026-10-24, ZCT-2113660144497782784: readTree/prepareSession used to wait indefinitely, the sidebar stayed "connecting", new task spun forever, each refresh occupied another libuv thread, and after 4, all Host file operations stopped returning). When the previous stat for the same path has not returned, reuse it instead of starting another; 30 seconds after the first start without a return, report unavailable, and later reads get unavailable immediately. Once that stat returns, delete the record, and the next read re-checks; only in-flight calls are reused, results are never cached.
- Zero-root projects with no primary directory are not marked missing; when a configured primary directory is invalid, the original path must not be re-mkdir'd, an additional directory must not be re-picked, and it must not fall back to a global task.
- Every readTree/readProjects re-checks, with no permanent caching and no polling. After the directory recovers or the primary directory is edited, the next refresh restores the entries. The UI refreshes on focus, discarding late responses by request sequence number.
- prepareSession re-checks before returning cwd, rejecting invalidation between the refresh and the click; a failure changes neither project roots nor existing tasks. Filesystem changes after the final check are still reported by the actual execution entry.
- Remote directories are checked only by the existing remote Host attachment; remote paths are never stat'd locally, and no connection/Host/Agent is created. Mobile shared-host reads the same state, and the desktop continuous and mobile replayable message-flow boundaries stay as they are.
- In light and dark themes the title keeps its original dimming degree but gets no disabled/aria-disabled for the invalid directory; the buttons themselves take keyboard focus, avoiding duplicate focus. The new and view-files buttons keep disabled semantics. A remote Host offline still follows the original non-expandable constraint.
- Primary directory existence limits new tasks and view files; the collapse state is still held by the original sidebar preference owner, and invalidation and recovery do not force-collapse. Historical clicks reuse the original task selection/read-only restore chain, never modifying cwd or recreating directories for read-only browsing.

## Acceptance

1. After the primary directory of a single/dual-root project is moved away: the title is dimmed but expandable/collapsible and opens real historical messages; inline/context-menu new and view files are disabled with accurate hints; with additional directories still present, the file tree cannot be opened nor a new task created; the edit entry is usable.
2. After the directory is moved back, a focus refresh restores it; only-additional-directory-missing and empty projects never trigger the primary-directory disable.
   VP-ROOT-03: after the directory is moved away, both top new and the shortcut show a localized toast, the current history or draft is unchanged, and the old directory is not recreated; repeated operations still show the hint, and after the directory recovers both entries create normally. Desktop and mobile both cover Chinese/English and light/dark themes; the mobile candidate `manual-review/pending/conversation-session-new-task-missing-root-mobile.test.ts` verifies the creation-failure hint, draft retention, and recovery through the real shared-host chain.
3. Real Host unit tests verify missing/plain-file/recovery, prepareSession re-check, and no side effects; remote routes are not probed locally.
4. The pending E2E `conversation-session-project-missing-primary-root.test.ts` covers real directory move-away/recovery, window refresh, hover, context menus, light/dark themes, and narrow layouts; a narrow layout is not equivalent to real mobile shared-host verification.
5. When the primary directory stat never returns: real Host unit tests verify readTree returns unavailable at the deadline, immediately afterward, starts only one stat, prepareSession refuses with no side effects, and recovery after the stat returns; the pending SSH E2E `conversation-session-remote-workspace-folder-thread-exhaustion-ssh.test.ts` verifies the remote sidebar shows inaccessible, new is disabled, and other projects on the same device open as usual.
6. VP-ROOT-02: with the real directory present, history and the input box work; after a full exit, move the directory away, restart and open the same history, and the bottom shows the above notice with no input box/send button, history kept, and the original directory not recreated; restore the directory and restart, and the notice disappears and the input box returns. Covers Zai Light / Zai Dark, Chinese/English, 1200px / 390px layouts; at 390px with the desktop sidebar collapsed, notice wrapping is verified, not counted as a real mobile shared-host chain. Candidate case: `packages/desktop/test/e2e/conversation-session/projects/manual-review/pending/conversation-session-workspace-readonly-notice.test.ts`.
