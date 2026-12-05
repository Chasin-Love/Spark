# Root Startup Render Block Desktop Boundary

## Background

`isStartupRenderBlocked` is a desktop startup guard: after React takes over the root, it waits for tab restore, initial workspace injection or auth state to settle before showing the real UI. Mobile Web remote control enters through the shared-host attachment chain, where the pairing loading page already covers workspace bridge setup; after entering `Root` it must not use the desktop startup-blocking branch.

## Design

- `RootProps.isDesktop` is the sole runtime-end boundary.
- `Root.tsx` only calls `shouldBlockRootRender(...)` and enters the `isStartupRenderBlocked` branch when `isDesktop === true`.
- The Web end and mobile Web remote-control end do not use `isStartupRenderBlocked`.
- After mobile Web remote control enters `Root`, if the initial workspace tab has not finished its effect injection, `Root` uses the `initialWorkspaceLoadingFallback` passed by the Web entry to keep showing the same "已配对，正在加载工作区..." ("Paired, loading workspace...") page until `workspaceShellPath` appears.
- Desktop and normal Web server entries pass no `initialWorkspaceLoadingFallback` and are unaffected by the mobile transition page.
- `RootStartupLoading` keeps its desktop startup-shell role, introducing no viewport or user-agent checks.

## Verification

- New Root SSR test covering the desktop blocked startup rendering `data-testid="root-startup-loading"`.
- New Root SSR test covering the Web end not calling `shouldBlockRootRender(...)`.
- New Root SSR test covering mobile Web rendering the passed loading fallback before initial workspace injection.
- Run `pnpm typecheck` and `pnpm lint`.
