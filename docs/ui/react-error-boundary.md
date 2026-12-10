# React Error Boundary

`packages/ui/src/ErrorBoundary.tsx` now provides the shared `AppErrorBoundary`, wrapping `ZCodeIntlProvider` and `Root` uniformly from both the desktop and web renderer entries.

The purpose is simple:

- React render / lifecycle exceptions no longer unmount the whole tree into a white screen
- The fallback page uniformly logs errors through `packages/ui/src/logger.ts`
- The user can still at least "重试" (retry) or "刷新应用" (refresh app)

The current strategy is "survive first, recover second":

- `重试` (retry): clear the error boundary state and re-render the current tree
- `刷新应用` (refresh app): refresh the current renderer directly, for when the Provider or initialization state is already corrupt
- Desktop additionally injects `onRestart`, providing "重启应用" (restart app): an emergency restart through the main process, not depending on Providers inside the broken tree. Web / mobile do not get this ability and keep page refresh. Scope and acceptance are in [crash restart](../desktop/crash-restart.md).

For finer-grained isolation later, secondary Error Boundaries can be added in local areas like the workspace, sidebar and right panel, but the root boundary must stay so a white screen never returns.
