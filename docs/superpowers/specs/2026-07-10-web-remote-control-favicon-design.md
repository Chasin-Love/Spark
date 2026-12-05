# Web Remote Control Browser Tab Icon Design

## Background

When the phone opens the Web Remote Control page in a browser, the tab shows the browser default icon. The root cause: `packages/web/index.html` only sets the page title without declaring a favicon, and `packages/web/public` has no Spark brand favicon either.

Local `pnpm dev:web-remote-control` has an extra problem: in some dev scenarios Chrome makes no separate network request for the favicon, relying only on icon metadata already available in the entry HTML. Serving only the `/favicon.ico` or `/remote/favicon.ico` static asset cannot cover that case.

## Goals

- The Web Remote Control page shows the same Spark icon as the desktop App in common desktop and mobile browser tabs.
- Reuse the existing desktop App icon directly, without redesigning brand assets.
- Do not change the desktop continuous chain, the phone replayable chain or any remote-control business state.

## Non-goals

- No PWA manifest added.
- No Apple Touch Icon or Android icon dedicated to "add to home screen".
- No changes to the page title, launch screen, theme or other UI.

## Design

Copy the desktop multi-size icon `packages/desktop/build/icon.ico` as-is to `packages/web/public/favicon.ico`, kept for the traditional favicon path and build output. At the same time, embed the existing App small-size PNG icon inline in the `<head>` of `packages/web/index.html`:

```html
<link rel="icon" type="image/png" href="data:image/png;base64,..." sizes="32x32" />
```

ICO is chosen because the existing file already contains multiple sizes, letting the browser pick the right layer for the tab display density; copying it into Web's `public` directory lets Vite serve the static asset in both dev and production builds. The entry HTML uses a data URL to cover the Chrome dev case where no favicon network request is made, so the browser gets the icon while parsing the HTML. The data URL comes from `public/logo/icons/32x32.png`, whose icon set's `icon.ico` is binary-identical to the desktop `packages/desktop/build/icon.ico`.

The local `dev:web-remote-control` script keeps using the Vite root base to preserve the existing `/remote` SPA routing behavior; otherwise Vite would intercept `/remote` into a base URL hint page.

## Verification

- Add a regression assertion in the existing `packages/web/test/webRemoteControlBootstrapShell.test.ts` confirming the entry HTML embeds the `public/logo/icons/32x32.png` data URL favicon.
- Assert the Web favicon's binary content matches the desktop App ICO, preventing accidental use of the same-named generic file icon from Material Icons.
- Assert in the root build scripts test that `dev:web-remote-control` keeps starting Vite with the root base, covering the local copy-link scenario.
- Run the Web targeted tests, `pnpm typecheck` and `pnpm lint`.
- Run a Web build with a non-root base, confirming the output HTML keeps the base-independent data URL favicon and the traditional `favicon.ico` file lands in the build output.

## Compatibility and risks

The change only touches Web static assets and HTML metadata, leaving React components, services, protocols, workspace identity and the remote-control message flow untouched. Business behavior on desktop and phone is unchanged. Browsers may cache the old favicon; for the first verification after release, use an incognito window or a hard refresh to rule out cache effects.
