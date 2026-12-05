# Browser Empty State Compact Style

## Background

The embedded browser shows an empty state before any navigation. The old styling used a large icon and large title font, which felt too heavy in the high-density workspace of the right pane.

## Goals

- The browser empty state logo uses `size-16`, avoiding overpowering the address bar and pane content hierarchy.
- The icon uses `foreground` with `opacity-30`, inheriting the theme primary color while lowering visual weight.
- `mb-6` between icon and title keeps the empty state compact but not crowded.
- The main title uses `text-sm`, matching the workspace title level.
- Secondary description text is fixed at `13px`, matching the Design System auxiliary text rule.

## Scope

- Adjust the visual styling of `BrowserEmptyState` in `packages/ui/src/EmbeddedBrowserPaneParts.tsx`.
- The webview creation timing of human blank tabs is in this spec; navigation results, the agent guest handshake,
  the remote-control chain and the persistent lifecycle of created guests are unchanged.

## Empty-page guest creation boundary (added 2026-08-17)

- A human browser tab the user created without confirming navigation only renders the empty state and creates no
  `src="about:blank"` `<webview>`. An Electron guest uses its own composited surface, and synchronous creation would
  paint a white first frame before React's masking and hiding styles take effect.
- An address bar draft never triggers guest creation; only an Enter confirmation, an initial URL or an external navigation request does.
- A human empty state that never requested a guest shows the Globe icon directly, never reading `isReady=false`
  as loading; only when a guest was requested and is not ready yet does the spinner show.
- URLs from before guest creation keep queueing through `pendingUrlRef`, and after `dom-ready` the new guest
  takes over `loadURL`. Once created, the guest stays mounted, never rebuilt on empty-state or visibility changes.
- An agent/browser-use tab still needs to create and report its guest before the first navigation, or main waiting for
  attach and the first browser command would wait on each other in a loop. Residency restore also keeps mounting immediately.

```text
human blank tab -> empty state -> confirm navigation -> create guest -> dom-ready -> loadURL
agent/restore tab -> create guest -> did-attach -> main takes over/restores
```

## Verification

- Unit tests cover a human blank tab starting with no webview, a draft with no webview, and creation plus navigation consumption after Enter.
- Unit tests cover the empty state without a guest showing Globe instead of a spinner.
- Unit tests cover the agent tab still reporting its guest before the first navigation.
- The formal Electron E2E `browser-empty-state-deferred-guest.test.ts` covers
  the real lifecycle of a human tab: a fresh blank tab has no guest in either the renderer DOM or main `webContents`,
  typing in the address bar without Enter keeps the empty state; after Enter exactly one guest is created, consuming the pending URL and showing the page.
- Run `pnpm typecheck`.
- Run `pnpm lint`.
