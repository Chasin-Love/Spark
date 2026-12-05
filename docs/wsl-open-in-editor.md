# Open remote workspace files with local apps

## Background

The `workspacePath` of a WSL remote workspace is a Linux path inside WSL, for example `/home/user/repo`. That path must keep being handed to the remote host / agent / terminal; it must not be rewritten to a UNC path early for Windows desktop apps, or it would pollute remote execution semantics and workspace identity.

But the "Open in Editor" entry in the desktop title bar runs in the Windows main process. Passing `/home/user/repo` directly to the Windows-side VS Code or Explorer makes the host treat it as a local path, causing an open failure or opening the wrong location.

## Design

- When a WSL remote workspace opens VS Code / VS Code Insiders, the main process builds a VS Code Remote-WSL URI: `--folder-uri` for directories, `--file-uri` for files.
- When a WSL remote workspace opens Windows Explorer, the main process temporarily converts the Linux path to a UNC candidate path only at the platform boundary: prefer `\\wsl.localhost\<distro>\...`, fall back to `\\wsl$\<distro>\...` on failure; files are located with `/select,`, directories open directly.
- Passing WSL Linux paths directly to other local editors is not supported. The UI only shows VS Code / VS Code Insiders / Explorer, avoiding local apps like Cursor, JetBrains, Terminal misusing Linux paths.
- If the WSL target lacks a distro, the main process resolves the default distribution via `wsl.exe -l -v --all`; only on resolution failure does it return a clear error, no longer falling back to passing the bare Linux path.
- SSH remote files only show VS Code / VS Code Insiders, which support Remote-SSH URIs; targets without a local path mapping like Docker show no local editors, avoiding treating a Linux path as a local path.
- Chat Markdown links, the Assistant Preview Card, change summaries and Diff previews must carry `workspacePath`, `workspaceIdentity` and `workspaceRemoteSessionId` together. Remote target matching uses identity/session to remove ambiguity when multiple remotes share a path; path display and execution still use `workspacePath`.
- A Markdown link may only treat an explicit trailing `/` as a directory display hint; it must not guess the filesystem type from the extension. An "open with" action must first run `stat` through the current workspace scope's file service, then pass the real `file/directory` as `pathKind` to the main process; when the type cannot be confirmed, no local editor may be invoked. Directories use `--folder-uri` or open Explorer directly; files use `--file-uri` or Explorer `/select,`.
- The file manager actions in the workspace file tree, review area changed files and project/task menus must reuse the same remote target resolution result. Only an exact match to a WSL target may invoke Windows Explorer; the review area and project menus keep the "open directory" semantics and pass `pathKind: "directory"`. SSH and Docker do not expose local file manager entries.
- Editor fallbacks produced by remote capability filtering apply only to the current UI and must not overwrite the user's global editor preference; persistence is only allowed when the user explicitly picks an editor.

## Impact

- Platform path conversion only happens on desktop: WSL uses Remote-WSL URI/UNC, SSH uses Remote-SSH URI; Web and mobile still do not launch local apps directly.
- The UI capability filtering and workspace scope threading cover WSL, SSH, Docker and ordinary local workspaces alike. Docker fails closed because it has no reliable host path mapping.
- Ordinary local workspaces keep opening by local path and do not require `workspaceIdentity`.
- File manager actions on native Windows, macOS and Linux keep using the existing local platform implementations; the WSL branch only takes effect when the remote identity resolves exactly to WSL.
- Does not change the semantics of remote host, agent, terminal, Web remote control, task realtime or workspace identity.
