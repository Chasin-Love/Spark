# Built-in browser address-bar actions and more-menu spec

> Status: implemented (2026-07-31)
> Scope: `packages/ui` unified built-in browser chrome; no changes to the Browser Use protocol, guest lifecycle, or remote-control message flow.

## 1. Goals

The built-in browser provides an "open in default browser" capability to the right of the address bar, while reducing action density in the narrow sidebar.

The address input is fixed at `h-7 rounded-lg` (28 CSS px tall, 8 CSS px radius); the outer toolbar keeps `h-12` (48 CSS px) and vertically centers the address box and action buttons.

A new human browser tab shows the empty state immediately and does not create the underlying `<webview>` before a navigation is confirmed. Address-bar content is an uncommitted draft before Enter: typing, pasting, or clearing the draft must not close the empty state or show the `<webview>` early; only after a valid URL is submitted, an existing URL is restored, or an external navigation request arrives does it enter the navigated state and show the `<webview>`.

The `<webview>` node itself always uses a `#FFF` background, regardless of load state or Spark light/dark theme. The human empty state delays guest creation, avoiding an initializing blank page compositing a white first frame early; the guest is mounted and shown only after navigation is confirmed. No extra overlay may be added and no CSS may be injected into the guest page; the page's declared background paints normally on top of that white base.

The full priority of address-bar actions is fixed as:

```text
free size -> select element -> open in default browser -> debug
```

The actual chrome keeps only the first two actions resident, with the third slot fixed as a "more" menu:

```text
+---------- address ----------+ [free size] [select element] [more]
                                                       |
                                                       +-- open in default browser
                                                       +-- debug
```

## 2. Interaction contract

- After a valid URL is submitted, the address bar immediately shows the normalized target address. The first guest's initializing `about:blank` commit and load-finish events must not clear that address; the target address stays while waiting for the server response.
- An attachment download does not commit a navigation: after confirming the download event and navigation rejection of the same guest / URL, if the address bar still shows that download URL, it reverts to the current committed address; if the user has edited another draft or submitted a new URL, it is not overwritten. Download notification and navigation rejection must converge in either arrival order, and ordinary load events still never backfill the address bar.
- The address bar updates with real main-frame navigation commits, including redirects, page links, back/forward, and in-page navigation; subframe and general load-state syncs never backfill the address draft. When the user actively opens `about:blank`, an empty address is still shown.

```text
submit URL → address bar shows the target → initializing about:blank (does not overwrite)
                         → real main-frame commit → address bar shows the final URL
                         → download confirmed uncommitted → download address falls back to the committed URL
```

- "Free size" and "select element" keep their existing icons, active states, disabled states, and order.
- "More" is the third resident icon button to the right of the address bar, openable by mouse and keyboard.
- The menu shows the two collapsed actions in full priority order:
  1. Open in default browser.
  2. Open debug tools.
- "Open in default browser" uses the currently loaded page URL, not an uncommitted draft in the address bar.
- External open is allowed only when the current page is `http:`, `https:`, or `file:` and the guest is ready; `about:`, `data:`, empty pages, and not-ready states stay disabled.
- "Open debug tools" follows the existing guest-ready gate and `webview.openDevTools()` behavior.
- The menu closes after any item is clicked; errored or detached guests keep using the existing safe-call and UI logger diagnostic boundaries.

## 3. Platform and state boundaries

External open reuses `IPlatformService.openExternal`:

```text
  BrowserToolbar menu
  -> UnifiedBrowserView reads the current guest URL and validates http/https/file
    -> IPlatformService.openExternal(url)
      -> Desktop: Electron shell
      -> Web fallback: window.open
```

- No new UI may access `window.zcode` directly.
- No new Desktop main / host process business state, and no new synchronous IO.
- Desktop `desktop-continuous` and mobile `web-remote-replayable` stream, snapshot, queue, and owner/lease semantics all stay unchanged.
- Web currently does not expose the embedded-browser capability; shared components stay platform-injection compatible.

## 4. Verification

- Component tests constrain the resident actions to exactly "free size, select element, more" and verify the DOM order.
- Menu tests constrain "open in default browser" to come before "debug".
- With an `http/https` current page, clicking external open calls `platform.openExternal(currentUrl)` exactly once.
- An uncommitted address-bar draft cannot override the current page URL.
- External open is disabled and never calls the platform for `about/data` and guest-not-ready; all `file:` pages are allowed to call the platform.
- The debug menu item keeps calling the current guest's `openDevTools()`.
- App business unit tests are retired; run the affected Desktop E2E, `pnpm typecheck`, `pnpm lint`, and architecture checks.
- `browser-empty-state-deferred-guest.test.ts` withholds the first HTTP response, asserting the address bar keeps the target while the guest is still on the blank page; after releasing the redirect it shows the final address, and after actively opening a blank page the address bar is empty.

- CR-01: after a real attachment download completes, the page remains at the original URL, and the address bar and restored URL converge to the original page; covers the download notification arriving after the navigation rejection, downloads started from a blank page, and a late notification not overwriting a new draft. Production E2E: `browser/files/browser-download-navigation-address.test.ts`.
