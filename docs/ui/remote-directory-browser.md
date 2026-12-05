# Remote Directory Browser

The directory picker after a successful remote connection reuses `DirectoryBrowser`, browsing the remote filesystem through the current remote workspace session's `systemService` and `fileService`.

## Starting path

- On first entering the directory picker, `DirectoryBrowser` calls the current service set's `systemService.info()`.
- The starting path uses the returned `homedir`. When the SSH login user is `root` it is usually `/root`; ordinary users usually get `/home/<user>`.
- The path input shows and submits remote absolute paths, never local paths.

## Directory display

- Directory contents are read on demand for the current path via `fileService.readdir({ path })`.
- The directory picker only shows entries with `type === "directory"`; files never appear in the list.
- Directory symlinks are returned by the service layer following the target type; when a symlink's target is a directory it returns `type === "directory"`, so the directory picker must show it and allow entering it.
- A directory symlink only changes the list icon: when `isSymbolicLink === true` a symlinked-directory icon shows; click and selection behavior still treats it as a directory.
- Clicking a directory entry enters that directory and refreshes the path input and the subdirectory list; the bottom "open workspace in this directory" confirms the currently browsed path. A directory entry must not only toggle a selected style, or the user loses the way to step into subdirectories level by level.
- `..` is a UI-provided way back to the parent, not a real entry returned by `readdir`.
- When nothing displayable remains after filtering, show "no subdirectories".

## Hidden directories

- The default keeps the old behavior: `includeHidden` is not passed, hiding dot directories like `.ssh`, `.config`, `.cache`, avoiding too much noise in the initial view of a remote home directory.
- The directory input area provides a "show hidden directories" button.
- Once the user turns it on, the current path is re-read as `fileService.readdir({ path, includeHidden: true })`.
- When on, only hidden directories are shown additionally; hidden files keep being filtered out by the directory picker even if the service layer returns them.
- When the user turns it off, the current path is re-read by the default rules and hidden directories become invisible again.

## Scope

- This feature only changes `DirectoryBrowser`'s UI display and the `fileService.readdir` parameters.
- It does not change any semantics of remote connection, remote workspace session, workspace identity, task realtime stream, desktop continuous or web remote replayable.
