# File-association apps

System associations are the only source of truth. The module only accepts real local files; directories, remote identities, and bad paths fail closed.
Queries never write system state; the default marker comes from the system, not inferred from order. Opaque app IDs contain no command; opening queries again and matches.
The native adapter handles query and launch; the Windows native query batch-resolves resource paths and signed indices and returns bounded PNGs, explicitly returning no icon on failure instead of passing off a plain EXE file icon as an app resource. macOS/Linux still rely on the IPC caller injecting the existing app-icon capability. An icon failure does not hide a valid app.
Each call is independent, with no persistent cache across workspaces, files, or install state; no session, Host, or Agent is created.

The shared WPS launcher's suite AppID is kept separate from the current ProgID; all formats use the real suite entry icon registered under that AppID in AppsFolder, keeping an independent icon identity with no fallback to the Writer icon. Names and public launch IDs are unchanged, and icon priority for other apps is unchanged.

Compositions opened through system associations that execute files (executable-class extensions on the current platform, or macOS terminal/script-class apps) ask the user through the injected confirmer before launch; cancel returns \`{ success: true, cancelled: true }\`, which is not a failure. The default open entry reuses the same check; rules are in \`docs/file-preview-open-apps.md\`.
