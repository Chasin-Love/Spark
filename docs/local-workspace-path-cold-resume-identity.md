# Local workspace path and cold-resume identity boundary

## Status

- Type: bug fix spec
- Scope: desktop local workspaces, CLI session persistence, V4 conversation cold resume
- Unchanged: remote workspace identity, and the delivery semantics of desktop `desktop-continuous` and phone `web-remote-replayable`

## Problem

Local workspaces may omit `workspaceIdentity`; the identity key follows the existing rule:

```text
workspaceKey = workspaceIdentity?.trim() || workspacePath
```

The `workspacePath` returned by the directory picker may keep a trailing `/`. That value feeds workspace identity state such as the provider registry, tabs and the task index; when the CLI creates the runtime it also resolves the execution directory without the trailing `/` via `path.resolve` and writes it back to the session's `path` / `directory`. After a CLI restart, V4 cold resume rebuilds the workspace reference only from the path stored in the session, so the same local directory ends up with two distinct keys:

```text
current attachment / provider registry   /home/user/project/
session cold-resume path                /home/user/project
```

This is not a provider catalog lookup problem; the workspace identity info is overwritten by the execution path at the boundary between runtime and persistence.

## Semantic boundary

`workspacePath` and `workingDirectory` must be stored separately:

```text
directory picker / current attachment
  workspacePath: /home/user/project/
             |
             +--> workspaceKey / provider registry / task index
             |
             +--> AgentRuntimeConfig.workspacePath
                        |
                        +--> session.path + session.directory (identity restore)

execution path
  workspacePath: /home/user/project/
             |
             +--> path.resolve(...)
                        |
                        +--> workingDirectory: /home/user/project (cwd / files / Git)
```

- `workspacePath`: keeps the actual path representation the caller passed, used for local workspace identity restore.
- `workingDirectory`: may be normalized, used only for execution semantics like command cwd, file reads/writes and Git.
- `workspaceKey` is not globally normalized, avoiding migration or breaking existing persisted keys like tabs, the task index and the provider registry.

## V4 cold resume

The conversation subscribe already sits inside a trusted workspace attachment, so it must pass the current `workspace` reference to cold resume:

```text
desktop / web attachment
  -> v4/conversation/subscribe { sessionId, workspace }
  -> ColdSessionResumeCoordinator
  -> activateSessionForResume({ sessionId, workspace })
  -> provider registry hits on the current workspaceKey
```

Priority:

1. the `workspace` carried by the current subscribe;
2. only when the caller has no workspace context, fall back to the persisted session's `path` / `directory`.

This both fixes persistence for newly created sessions and immediately restores historical sessions that older versions already wrote with the no-trailing-`/` path.

## Acceptance scenarios

1. When the local workspace path carries a trailing `/`, the new session persists that path while the runtime cwd stays normalized.
2. When a historical session was recorded without the trailing `/` and the current attachment carries the trailing `/`, cold resume uses the attachment workspace, and the provider model works and can keep sending messages.
3. A compatibility call without current workspace context can still resume from the session persisted path.
4. A remote workspace keeps carrying `workspaceIdentity` and `remoteSessionId` in full, not separately isolated by `workspacePath`.
5. Desktop continuous and phone replayable only share workspace reference pass-through, without changing snapshot, gap, queue or message delivery boundaries.
