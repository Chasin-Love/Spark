# Desktop Open Folder From System Context Menu

## Background

The system file manager's folder right-click menu needs an entry that hands the user's currently selected local folder to Spark. The entry's semantics equal the `Open folder` in the empty-state menu above the main input box: skip the directory-picker dialog and open the given directory directly as a workspace.

## Project attribution (fixed 2026-10-22)

- When the desktop explicitly opens a local directory, reuse an undeleted local project containing that root; if none, create a single-root project named after the directory.
- When multiple projects contain the same root, prefer the project with that directory as its primary directory, then choose stably by project position and ID. Do not modify existing projects' names, roots, primary directories, or order, and do not restore deleted projects.
- The Host finds or creates via `saveProject({ roots: [path], reuseExistingRoot: true })` in one write transaction; this option is only for ID-less local single-directory opens and does not change normal project-save behavior. The Host's directory normalize rules are reused.
- Cold start, running IPC, and cross-window activation all get the project ID first, then hand the specified directory and the explicit project attribution to the draft; attribution is never decided by an old draft cache. The directory remains the user-selected one.
- The UI keeps using navigation sequence numbers to reject late results; failures keep the original session and show an error. Normal startup restore, renderer reload, explicit tasks, Web, mobile, and remote workspaces keep their original rules.

```text
system directory entry → Host validates the directory → write transaction: find project / create project
                                      ↓
                         projectId → activate directory → project draft
```

Regression cases: OFP01 cold-start creation; OFP02 running creation and repeat-open reuse; OFP03 existing-project reuse overriding the old draft attribution; OFP04 repeat-open dedup, deleted/cross-Host exclusion, and failure/late navigation. The Electron candidate is at `packages/desktop/test/e2e/conversation-session/projects/manual-review/pending/conversation-session-system-open-folder-project.test.ts`; storage and hook unit tests supplement the boundaries. The system right-click entry does not apply to mobile, and mobile initialization keeps its original regression.

## Scope

- The trigger is a folder right-click menu service in macOS Finder; no new UI is added inside the Spark App.
- The Finder service display name follows the Spark app language: `zh-CN` shows "在Spark中打开", `en-US` shows `Open in ZCode`.
- Only a single folder is supported. On multi-select, the system service script should pass only the first directory.
- Only local absolute directory paths are supported: no remote workspaces, no mobile `/remote`, no current-directory clicks on file-manager blank space.
- The macOS side accepts `zcode://workspace/open?path=<encoded-absolute-directory>`.
- The Windows side accepts `--open-workspace <absolute-directory>` or `--open-workspace=<absolute-directory>`.

## macOS data flow

1. Spark Desktop installs or updates `~/Library/Services/Open in ZCode.workflow` on macOS startup and app-language switches; the workflow filename stays stable to avoid multiple leftover Finder services after upgrades, and the service menu display name is written in the current app language.
2. The Finder Quick Action / Service receives a single folder path.
3. The service script applies `encodeURIComponent` to the absolute path and calls `/usr/bin/open "zcode://workspace/open?path=..."`.
4. The Electron main process parses the deep link, validating the scheme, host, path, and directory existence.
5. The main process sends the directory path to the renderer through the `OpenWorkspacePath` IPC; on cold start it caches first and delivers once the renderer is ready.
6. The renderer reuses `handleSelectProject(path)`, keeping the existing tab dedup, cross-window activation, and recentProjects update logic.

The installed workflow must be compatible with both the user-directory workflow and the system workflow bundle structures: `Contents/document.wflow` and `Contents/Resources/document.wflow` both get the same content. `workflowMetaData` uses the same `serviceApplicationBundleID` as the system's built-in workflows, and marks the input type as `com.apple.Automator.fileSystemObject.folder`.

## Windows data flow

1. Spark Desktop installs or updates the current user's Explorer right-click menu registry entries on Windows startup.
2. The registry write is `HKCU\Software\Classes\Directory\shell\ZCode.OpenInZCode`, with menu text `Open in ZCode` and the icon pointing at the current Spark executable.
3. The registry write is `HKCU\Software\Classes\Directory\shell\ZCode.OpenInZCode\command`, with the command `"<ZCode.exe>" --open-workspace "%1"`.
4. `HKCU\Software\Classes\Drive\shell\ZCode.OpenInZCode` is written in sync, supporting right-clicking a drive root directory.
5. When Explorer triggers it, a second Spark process starts; Electron single-instance parses `openWorkspacePath` from `additionalData` or argv.
6. The main process reuses the local directory validation and the `OpenWorkspacePath` IPC; on cold start it caches first and delivers once the renderer is ready.
7. The renderer reuses `handleSelectProject(path)`, keeping the existing tab dedup, cross-window activation, and recentProjects update logic.

Windows does not use `zcode://workspace/open` as the Explorer menu command because a registry command can pass `%1` directly as argv, avoiding spaces, `&`, `#`, `%` in paths entering the URL encode/decode chain. The registry writes go to HKCU and need no admin rights; a Windows 11 top-level modern-menu COM extension is not implemented for now, so the menu item shows in the system's default legacy shell menu.

## Boundaries

- Multi-select: only the first directory is handled; the rest are ignored.
- File selected: the system menu config should restrict to folders; the App side rejects non-directory paths.
- macOS paths containing spaces, Chinese, `&`, `?`, `#`: the service script must encode; the App side decodes via URL query.
- Windows paths containing spaces, Chinese, `&`, `?`, `#`: Explorer passes argv via `"%1"`; the App side does no URL decoding.
- Windows path is a drive root: passed through the `Drive\shell` registry entry, e.g. `C:\`.
- Windows path from a UNC or a nonexistent directory: the App side rejects after validation fails; the current feature only promises local absolute directories.
- App not started: after a deep-link cold start, the directory opens once the renderer is ready.
- App already has windows: send to the currently focused window or the first available one, then the UI's `activateOrSetWorkspace` handles cross-window dedup.
- `allowOpenWorkspace=false`: the renderer side refuses to execute, preventing system services from bypassing the current mode constraints.

## Finder service script reference

The App writes this workflow automatically; the script below is the actual logic of the `Run Shell Script` action, kept for comparison during troubleshooting.

```bash
first=""
for item in "$@"; do
  if [ -d "$item" ]; then
    first="$item"
    break
  fi
done

if [ -n "$first" ]; then
  encoded=$(/usr/bin/osascript -l JavaScript -e 'function run(argv) { return encodeURIComponent(argv[0]); }' "$first")
  /usr/bin/open "spark://workspace/open?path=${encoded}"
fi
```
