# UI Error Boundaries

Spark's React error boundaries come in two layers:

- Root-level `AppErrorBoundary`: catches startup, Provider and Root-level exceptions, avoiding a whole-window white screen.
- Local `ScopedErrorBoundary`: isolates sidebar, header, chat, terminal, side pane, settings layer and other fault domains inside a workspace.

## Isolation scope

Local boundaries go inside stable layout containers first, so a fallback cannot break structural components like `ResizablePanelGroup`. For example the terminal and side pane boundaries live in their own `ResizablePanel` content layers instead of wrapping the whole panel.

## Reset Key

For workspace-level isolation, uniformly use:

```ts
const workspaceKey = workspaceIdentity?.trim() || workspacePath;
```

Different regions then append their own context keys:

- chat：`workspaceKey + activeTaskId`
- side pane：`workspaceKey + activeTabId`
- terminal/sidebar：`workspaceKey`

This way remote workspaces isolate by identity, while local workspaces keep falling back to the real path.

## Logging

Local boundaries uniformly log `error` through `packages/ui/src/logger.ts`, including `scope` and the React component stack. Async errors in event callbacks, Promises, stream handlers and the like are not caught by React Error Boundaries and still need explicit handling at the corresponding hook or call site.
