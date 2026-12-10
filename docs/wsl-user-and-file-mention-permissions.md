# WSL User and File Mention Permissions

## Background

A WSL remote workspace starts the remote host and agent through `wsl.exe`. WSL needs no SSH password auth, but every command still runs under some Linux user identity. By default, Spark uses the distro's default user.

The file mention `@` menu builds its candidate list recursively from the workspace root. Listing a directory on Linux needs read/execute permission on it; when a subdirectory was created by root or another user and is unreadable to the current user, `readdir` returns `EACCES` / `EPERM`.

## Design

- WSL connections support an optional `user` field. Empty means keep using the distro default user; filling in `root` starts the WSL host / agent / terminal chain as root.
- An empty `user` is the default-user semantics compatible with old versions; it must not generate a new workspace identity, nor make a historical WSL connection take a brand-new deployment path just because a user choice was added.
- The WSL `user` joins the remote workspace identity, so the default user and root connecting to the same path never share sessions, caches, queues or persistence keys.
- A non-empty WSL `user` only allows a displayable plain string: control characters, colons, slashes and backslashes are rejected, and length is capped, so an invalid username fails early instead of at connect time, and identity and log labels stay unpolluted.
- The dev-mode remote assets `mock-cdn` is only an offline cache; when the current version's cache does not exist, it must fall back to CDN/cache, so a WSL reconnect to an old address is not misjudged as a connection failure over a locally missing package.
- The connection UI shows a warning for the root user, saying files created later may belong to root. That warning does not block the connection.
- The file mention index skips a single unreadable or vanished directory and keeps showing the other accessible files. An unreadable directory must not fail the whole `@` menu.
- A remote workspace's prompt attachments are first uploaded from the host side into the remote user's private directory `~/.spark/tmp/prompt-attachments/<trace>/<random>/...`, then the host paths in the prompt are rewritten to the remote paths. Before upload the directory is chmod'd to `700`, and after upload the files to `600`, so long pasted text, images or locally cached attachments landing in the shared `/tmp` cannot be read by other users on the same machine.
- The current version does not auto-delete the remote prompt attachment directory when a task ends: those files sit under the current remote user's `~/.spark/tmp`, so retries/restores in the same session can keep reading them. If auto cleanup is introduced later, it must bind to the task/session lifecycle, delete only this trace's random private directory, and log only a warn on failure.

## Non-goals

- No automatic sudo or silent privilege escalation in the `@` menu.
- No password field for the WSL user; `wsl.exe --user` requires the target Linux user to already exist and consumes no password itself.
- No change to the realtime boundary of desktop `desktop-continuous` and phone `/remote` `web-remote-replayable`.
- This fix does not auto-clean attachment directories already written to `/tmp/forge-prompt-attachments` historically; old directories need manual handling by the user or a later migration script.

## Verification points

- A WSL default-user connection still passes no `--user`.
- A WSL custom-user connection passes `--user <user>`.
- A WSL root connection can establish an independent workspace identity.
- An invalid WSL username (containing `/`, `:`, control characters or overlong) is rejected at the UI and schema layers.
- The `@` file index does not break on `EACCES` / `EPERM` / `ENOENT` subdirectories.
- Remote prompt attachments: the remote private directory is created and tightened to `700` before upload, the files are tightened to `600` after upload, and the remote path contains an unpredictable random segment.
