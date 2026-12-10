# Gen UI External Links

## Goal and scope

A plain `<a href="https://example.com/subscribe">` in Gen UI navigates directly; when script control is needed, `window.forge.openExternal({ href })` is provided, returning `Promise<void>`. Both entries reuse the same host chain; no other page APIs are added.

```mermaid
sequenceDiagram
    participant Page as Gen UI page
    participant Host as current visible page host
    participant Platform as current client platform
    Page->>Host: ui/open-link {url}
    Host->>Host: validate page instance, visibility and HTTP(S) URL
    Host->>Platform: consume the sandbox native user gesture
    Platform-->>Host: gesture result
    Host->>Host: re-validate instance and visibility
    Host->>Platform: openExternal(url)
    Host-->>Page: success or error
```

## Behavior contract

- Absolute `http:` / `https:` URLs are supported; relative addresses, `file:`, `javascript:`, `data:` and other schemes cannot be opened through the host.
- Plain links are handled by page-runtime delegation, including dynamically added links, icons inside links, keyboard Enter activation, and left/middle clicks with modifier keys. `target` does not change host routing; the card itself neither navigates nor creates a guest window. Right-click keeps its original behavior.
- Clicks already `preventDefault()`-ed by the page are not re-handled. An empty href and a `#fragment` keep in-page behavior. `download` links are not turned into external opens; no download capability is provided this time.
- External links must be triggered by real user actions; synthetic clicks do not open, and page loads or timed calls without a user gesture are rejected. The host reuses the existing recent-native-gesture consumption mechanism and re-checks page validity after the async validation returns.
- The explicit API takes `{ href: string }` and its Promise rejects on failure; plain link failures are reported through the existing `forge:error` event. The Promise confirms the host has called the platform entry, not that the browser loaded successfully.
- The page host declares the `openLinks` capability and handles the standard `ui/open-link` request. The external-open function comes through dependency injection, never exposing the Desktop preload to the page, and never relaxing the existing navigation, new-window and download interception.
- The open action happens on the client viewing the page, with `IPlatformService.openExternal` deciding the actual browser behavior; a remote workspace runs no remote open command, sends no Agent message and adds no persistent state.
- Web / phone without a Gen UI sandbox keep the existing HTML degradation behavior; this change adds no Web sandbox and does not change the continuous / replayable message chains. No theme, copy or layout changes.

## Verification

In the existing Electron Gen UI integration fixture, verify with the production guest bridge, native gesture registration and CDP trusted mouse/keyboard events: plain links, nested content, dynamic links, `target`, modifier keys, middle click, keyboard and the explicit API each open exactly once; fragments, canceled default behavior, downloads, invalid URLs, synthetic clicks, gesture-less calls and hidden pages do not open. After holding the gesture response, hide the page and verify a late request does not open. A remote workspace card must call the client opener, and the existing state, follow-up, layout and page-reuse checks keep passing.

The fixture registers gestures through Electron native keyboard input, then hits the nested iframe with CDP trusted clicks/Enter (CDP itself does not trigger Electron `input-event`). The final platform opener is replaced by a recorder to verify request routing and failure propagation, without launching the system browser. Automation coverage is not equivalent to actual browser launches or manual-input acceptance on each OS.

Run `pnpm typecheck`, `pnpm lint`, the architecture gates and `node packages/desktop/scripts/gen-ui-e2e.mjs`. Actual platform coverage and checks that could not run are recorded in the commit message.
