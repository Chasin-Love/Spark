# Startup automatic fallback to the non-project conversation workspace (replaces the default project)

## Overview

On launch the app first tries to restore `lastWorkspaceSession`; if no workspace can be restored, it ensures `<dataBaseDir>/.spark/workspace/default` exists, activating and prewarming it with `workspacePurpose=conversation`. The UI stays "no project selected", and the user can chat directly.

## Decision criteria

- `lastWorkspaceSession.length > 0` → restore the last session normally
- `lastWorkspaceSession.length === 0` or the settings file missing → fall back into the conversation backing workspace

## Platform scope

Desktop (Electron) lands first; Web keeps the same startup semantics.

## Service layer changes

### fileService extension

Provide an idempotent method on `IFileService`:

```typescript
interface IFileService {
  ensureConversationWorkspace(): Promise<{
    path: string;
    created: boolean;
    workspacePurpose: "conversation";
  }>;
}
```

#### `ensureConversationWorkspace()`

- Check whether `<dataBaseDir>/.spark/workspace/default` exists
- Missing: `mkdir` it, return `{ path, created: true }`
- Present: return `{ path, created: false }`

The method is idempotent; repeated calls cause no extra side effects.

### settings write constraints

- `recentProjects` and `lastOpenTabs` may be written one after another in the same open-workspace chain
- Settings updates must be serialized, so a later patch never overwrites the earlier field

## Desktop startup entry

Desktop reads settings when the main process starts:

1. When `lastWorkspaceSession.length > 0`, allocate no new path; hand over to the renderer to restore the session normally
2. When `lastWorkspaceSession.length === 0`, ensure the backing path exists and pass the full conversation descriptor to the renderer, also as the Agent warmup target

This leaves exactly two main startup paths: restore the session, or enter the default workspace directly.

## Files involved

| File | Change |
|------|------|
| `packages/services/src/file/fileService.ts` | implement the backing workspace path and idempotent creation |
| `packages/shared/src/protocol.ts` | add `WorkspacePurpose` and the persisted descriptor |
| `packages/desktop/src/main/startupWorkspace.ts` | resolve session restore / conversation fallback at startup |
| `packages/desktop/src/main/index.ts` | wire in the startup fallback logic |

For the full current design see [2026-07-10-non-project-conversation-workspace-design.md](./2026-07-10-non-project-conversation-workspace-design.md).
