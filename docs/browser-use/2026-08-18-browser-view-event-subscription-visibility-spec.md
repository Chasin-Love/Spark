# Browser View Authoritative Event Subscription and Visibility Decoupling

## Background

Ticket ZCT-2089607799244095488 (3.8.0 Windows) reported "cannot open the sidebar bua". main logs show three
`newTab` calls in the same session all timed out in the 10-second attach window:

```text
14:55:09.535 newTab -> 14:55:19.540 waitForGuest timeout ok=false (10004ms)
14:55:29.891 newTab -> 14:55:39.892 waitForGuest timeout ok=false (9999ms)
14:55:50.514 newTab -> 14:56:00.525 waitForGuest timeout ok=false (10011ms)
```

In the same period `list`, `listUserTabs`, `browserVisibilityGet`, `browserVisibilitySet` all succeeded, with no renderer
crash, no error-level logs, and the full log has no `attachGuest` record (including skip / rejected), so the renderer never
reported the guest's `webContentsId` back to main, meaning the render side never created the webview.

All three `newTab` calls were adjacent to `system.listIntegratedTerminalShells` (only `SettingsPage` calls it), accompanied by
`getStaticTeamProducts`, `getEnterprisePricing`, `file-watcher.unwatch`, showing the settings page was active
during the failure. The user reproduced it: switching to the settings page while running a Browser Use conversation triggers it.

## Root Cause

`isWorkspaceVisible` carried two semantics at once:

- Display semantics: whether this view is shown to the user right now.
- Subscription semantics: whether to receive main's authoritative events.

`RootWorkspaceContent` passes `isWorkspaceVisible={!isSettingsTabActive}`, and `useAppPanels` hangs the four
Browser View event subscriptions on that flag. As soon as the settings page opens, the effect cleanup unsubscribes, and the
`BrowserViewReady` sent by main-side `onOpenTabRequested` has no receiver, `waitForGuest` waits 10 idle seconds and declares failure,
and the `newTab` branch then deletes the tab with `closeTabDurably(tab)`. When the user exits the settings page, no browser
tab remains in the sidebar; subjectively it looks like "the sidebar won't open".

main is the sole authority of the browser tab lifecycle, and the renderer is only a passive receiver. Using visibility to close subscriptions
lets authoritative events fall into a black hole while the settings page is up: a design flaw, not an occasional bug.

## Target Semantics

- Subscribing to main's authoritative events is independent of view visibility: the subscription stays resident while the settings page covers.
- Whether to grab focus is still decided by the existing `shouldReveal` (workspace / remoteSession / ownerTaskId scope matching), with no new
  pending reveal state.
- While the settings page is up the agent can create, navigate and operate iab tabs normally; tabs and web content are kept as-is after exiting the settings page.
- The settings page is an overlay; the App and side pane are not unmounted, so "keeping content" needs no extra state save or restore logic.
- Capability semantics stay gating: `isDesktop` and `supportsEmbeddedBrowser` keep participating in the decision.

## Event Chain

```text
Before the fix (settings page active -> isWorkspaceVisible=false)

  main (tab lifecycle authority)                    renderer
  --------------------------                  --------
  newTab
   +- ensureGuest
   |   +- onOpenTabRequested
   |       +- send BrowserViewReady ---X--->  subscription already cleaned up, event dropped
   +- waitForGuest (10s)
       +- timeout -> ok=false
           +- closeTabDurably --------------> tab deleted
                                              after exiting the settings page the sidebar has no browser tab

After the fix

  newTab
   +- ensureGuest
   |   +- send BrowserViewReady ----------->  subscription stays resident
   |                                          +- applyBrowserUseSidePaneEvent
   |                                          |   +- mount the tab (unconditional)
   |                                          |   +- shouldReveal decided by scope
   |                                          +- <webview> created and attached
   +- waitForGuest <------ browserViewAttachGuest
       +- attachGuest -> resolveWaiters ok=true
```

## Implementation Constraints

- `packages/ui/src/hooks/useAppPanels.ts`: four effects drop the `!isWorkspaceVisible` check:
  `onOpenBrowserUrl`、`onBrowserViewReady`、`onBrowserViewOperation`、`onBrowserViewVisibility`。
  all four are main-authority forwarding, and missing any one leaks events its own way: missing ready times out attach and deletes the tab, missing visibility makes
  `browserVisibilitySet` return ok without the UI moving, missing operation desyncs the tab operation indicator state,
  and missing `onOpenBrowserUrl` silently swallows in-page `target=_blank`.
- `isWorkspaceVisible` stays in the hook's parameter type, but the hook does not consume it. The display semantics are borne by `App.tsx`'s own consumption points;
  the parameter itself serves no runtime semantics, and the sole reason to keep it is a regression guard: unit tests pass `false` to express "settings page
  covering", and if visibility is ever written back into the subscription condition, the four cases fail immediately. Deleting the parameter deletes this layer of protection.
- `App.tsx`'s other consumption points are unchanged: `useGitAutoRefresh`'s `enabled`, `getCloseActiveContextSidePaneTab`,
  `runWorkspaceVisibleCommand`, `useWorkspaceMainViewSettingsExit` all use "user intent / performance" semantics.
- No pending reveal, no cached event replay: the existing `shouldReveal` already expresses focus semantics, and replay would fight main
  authority over the tab lifecycle.
- A hidden or 0-width pane's first `tabs.new()` can still attach, only getting a 0×0 viewport, covered by
  `browserGuestManager`'s `applyBackgroundViewportFallback` fallback; this path is unchanged this time.

## Acceptance

- With `isWorkspaceVisible: false`, `BrowserViewReady` still mounts the tab, and expands and activates on scope match.
- After `isWorkspaceVisible` switches from `true` to `false`, the subscription does not drop.
- With `isWorkspaceVisible: false`, visibility events can still switch the active tab.
- With `isWorkspaceVisible: false`, in-page `target=_blank` can still open a right-side browser tab.
- Unit tests cover the four above: `packages/ui/test/useAppPanelsBrowserViewLifecycle.test.ts`.

## Runtime Verification Record (2026-08-18, macOS dev)

With the settings page kept open, had the agent execute "open https://example.com with the built-in browser"; main and renderer
logs:

```text
18:12:38.983 [main]     browser-use execute start method=newTab
18:12:38.984 [renderer] [App] expand and activate browser-use tab tabId=iab-tab:2...
18:12:39.088 [main]     browser-use attachGuest tabId=iab-tab:2994a9a5... windowId=1 cdp=true
18:12:39.090 [main]     browser-use execute done method=newTab ok=true elapsedMs=107
18:12:39.221 [main]     browser-use execute done method=navigate ok=true
18:12:40.046 [main]     browser-use execute done method=playwright ok=true
18:12:42.712 [main]     browser-use execute done method=screenshot ok=true
```

`newTab` completed in 107ms (before the fix: deleted the tab after a 10004ms timeout), and during settings-page coverage navigate / playwright /
screenshot all succeeded, showing the guest did not get an unusable 0×0 state. After exiting the settings page the webview still exists,
visible size 385×216, the sidebar tab title synced to `Example Domain`, and the content is fully preserved.

