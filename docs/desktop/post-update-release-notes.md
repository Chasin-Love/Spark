# Post-Update Release Notes

Release notes are edited by infra directly in the runner shared directory's `latest.yml` via API, keeping the electron-updater-compatible `releaseName` / `releaseNotes`. z-code CI no longer generates per-version `changelogs/vX.Y.Z*.md`, no longer reads the root `CHANGELOG.md` to inject notes, and no longer generates a separate `latest-en.yml`; after approve, it first validates the shared directory's清单，校验通过后才上传。

After the auto-update download completes, the main process persists the current version notes to `pendingPostUpdateReleaseNotes` and broadcasts the same payload to the renderer with the `update-downloaded` state. Hovering the top-left update button picks Markdown from `releaseNotesByLocale` by current UI language; if an old feed has no localized fields, it falls back to the default `releaseNotes`. If the user尚未安装就重启应用，且 pending 版本仍高于当前应用版本，main 会用这份 payload 恢复待安装状态，但不会提前把它作为安装后的说明发给 renderer 确认。

If the user did not install through this auto-update chain (e.g. a website installer skipping versions), the disk may still hold pending notes for a **lower version**; at startup, if semver says that version is below the current `app.getVersion()`, the pending entry is dropped, avoiding a stale old-version changelog popup.

The current Root silently acks post-install pending notes, avoiding a popup interrupting the user. Markdown rendering reuses the existing message rendering capability.
