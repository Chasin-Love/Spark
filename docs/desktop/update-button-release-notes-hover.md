# Update Button Release Notes Hover

## Background

After the desktop auto-update finishes downloading, the top-left update button only shows an "installable update" entry. The release pipeline already injects the per-version changelog into the update feed's `releaseNotes`, but the renderer currently does not show this content on button hover.

## Goal

- On update button hover, show the release notes of the version currently downloading or installable.
- Shown content follows the UI language: `zh-CN` prefers the Chinese changelog, `en-US` prefers the English one.
- The main auto-check, download and install flows are unchanged.
- No new network request on hover, so update feed/CDN state cannot affect UI responsiveness.

## Design

When CI collects desktop artifacts it keeps the electron-updater-compatible `releaseName` / `releaseNotes` fields and additionally appends `releaseNotesByLocale` to the update YAML. That field holds the `zh-CN` and `en-US` titles and Markdown, for new clients to read directly from the `update-downloaded` event payload.

At `update-available`, the main process normalizes the multi-locale release notes into `PostUpdateReleaseNotesPayload.releaseNotesByLocale` and broadcasts them to the renderer with the `update-available` / `download-progress` states; after download completes it keeps broadcasting with the `update-downloaded` state and persists them for the post-install dialog. The old `onUpdateReady(version)` 事件只保留兼容用途，按钮展示详细内容以 `UpdateStatePayload.releaseNotes` 为准。

The main process takes the manifest electron-updater currently read as the `zh-CN` content; when the English notes need filling in, it fetches the same server-side manifest API again and merges that as the `en-US` content. The supplementary request reuses the current `platform` / `device_mid` / `channel` query params and `X-Platform` / `X-Release-Channel` / `X-Device-Mid` headers. This个补充读取只影响 release notes payload，不参与版本判断、下载 URL 解析或安装包校验，避免改变自动更新主流程。

The UI layer reuses the existing tooltip and Markdown rendering: without release notes it keeps the original short tooltip; with release notes, hovering the downloading or update button shows a compact overlay whose title always shows `v{version} 更新日志` / `v{version} Release Notes` in the current language, and below the title only the feed `releaseDate` date formatted in the current language, without adding an "update date" label或 “Release date” 前缀，正文渲染对应 Markdown。若当前语言没有对应内容，则回退到 payload 的默认 Markdown。按钮可见短文案、aria label、确认弹窗与下载中提示都走 i18n。

## Verification

- YAML injection tests cover `releaseNotesByLocale`.
- Auto-update main process tests cover the `update-available`, `download-progress` and `update-downloaded` states carrying release notes.
- UI unit tests cover the hover tooltip picking Chinese/English Markdown per the current locale.
- Main process tests cover the merged default feed and English sibling feed broadcasting to the renderer with the states.
