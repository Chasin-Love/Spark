# Built-in browser local HTML preview

## Boundaries

When the built-in browser opens a local `file://` `.html` / `.htm`, main converts it to a
`zcode-html://` address. Cards, the file tree and the address bar still use the existing open entries.
Only `persist:zcode-embedded-browser` installs the protocol handler; defaultSession keeps the existing loading logic,
and Web and mobile do not get the local preview capability injected. HTTP/HTTPS navigation semantics are unchanged.

Why the fix: Electron gives file pages extra cross-file read privileges by default; sandbox and
contextIsolation do not block those reads. The URL validation at first attach also does not cover later loadURL calls.

## Authorization and resources

- Only the main frame of a trusted host window may ask main to navigate a browser guest it hosts.
- Explicitly opening an HTML file authorizes its real containing directory and subdirectories; it does not automatically widen to the project directory or parent directories.
  Disk roots, network shares, hidden files/directories or non-HTML files are not allowed as authorization entries.
- Every resource request checks the URL, request method, directory signature, real path and plain-file type.
  Parent-directory traversal, encoded separators, symlinks pointing outside the directory, hidden files and directory listings are rejected.
- A real path only proves the "name" is inside the preview root, not that the "content" is: a hard link inside the subtree still realpaths to itself,
  yet shares an inode with a file outside the subtree (ZP-20261105-09). Resource reads therefore trust the file handle:
  1. `open` binds the file; later reads use only that handle, never reopening by path, leaving no replacement window between check and read;
  2. `realpath` must still be inside the preview root, and `stat` on that real path must yield the same (dev, ino) as the handle's `fstat`.
     POSIX uses st_dev / st_ino; on Windows, Node (libuv) provides the volume serial number and file index, compared the same way as (dev, ino);
  3. the handle must be a plain file, `st_nlink` (nNumberOfLinks on Windows) must be 1, and ino must be non-0.
     Multi-link files, or a missing file index, return 403 with a warning logged that contains no file content.
     Multi-link is rejected outright because every name of a hard link has equal standing: realpath returns only the name used in the request,
     and finding where the other names are requires scanning the whole volume; the handle layer also cannot tell "a hard link inside the directory pointing outside" from "a normal hard link inside the directory",
     so both are rejected together, with no "reject only targets outside the preview root" judgment and no exemption for directories like node_modules.
- Known false rejection: a page inside the preview root that directly references pnpm hard-linked files (usually under `node_modules`) gets 403 for those resources.
  This is an accepted cost, for the reasons above. From pnpm's default config, macOS APFS usually uses clones with nlink 1,
  so Linux and Windows are mainly affected; this inference has not been tested on each platform. A packaged `dist/` contains no hard links.
- Defense in depth (copy-on-serve, directory watch alerts, preview-page network isolation, banning hard-link creation in restricted environments) is not implemented this round
  and is only a follow-up suggestion.
- Response types come from an extension table inside the module, because handle reads no longer go through Chromium's file loader.
  The table's contents follow the types `net.fetch(file://)` returned per extension on Electron 44 / macOS before the fix;
  extensions outside the table get `application/octet-stream` with `nosniff`. Before the fix, such files were typed by content sniffing;
  now there is no sniffing, so off-table text files may become downloads and off-table scripts cannot load. Add newly common types into the table.
- Range requests are not handled; 200 with the full content is always returned. This matches the pre-fix behavior: the original `net.fetch` forwarded only the method,
  not the request headers. Small audio/video can still seek after a full response; large-file seeking needs a separate Range implementation and a `stream` declaration for the protocol.
- HTML's relative CSS, plain scripts, ES Modules, images and fetch data use the same preview origin.
  No wildcard CORS, no CSP bypass, no service worker. Root-absolute resource paths must be changed to relative paths.
- The built-in browser session rejects all raw file requests, including navigation, iframes and fetch.
  Standalone non-HTML file navigations show the original load error; they are not automatically authorized.
- Each directory uses a different signed hostname, so a page cannot modify its address to authorize other directories.
  The signing key lives only in the current main process; neither web pages nor preload get the key.
  Refresh and in-process guest restore reuse the address; a full exit clears the tabs, and old signatures are invalid at the next launch.
- The address bar display and "默认浏览器打开" (Open in default browser) convert back to the resolved local file URL; this conversion is display-only and does not authorize files.

## Ownership and sequencing

```text
宿主 renderer 的现有导航入口
  → main 校验 sender、guest 所属窗口和 browser partition
  → 分配 guest 导航序号 → 异步校验 HTML/生成签名 URL
  → 仍为最新导航且 guest 存活 → loadURL
  → Chromium 提交 URL → 既有进程内历史/恢复机制保存

页面请求 → browser session 协议 handler → 验签
  → open 绑定句柄 → realpath 在预览根内 → stat(真实路径) 与 fstat(句柄) 同一 (dev, ino)
  → fstat 句柄：普通文件且 nlink = 1 → 从同一句柄流式返回只读资源
  （任一步失败：关闭句柄，返回 403；句柄未通过前不读取内容）
```

main is the sole owner of the in-process signing key and navigation admission. Stale async results must not overwrite a newer navigation.
The renderer keeps using the existing pendingUrl and guest takeover receipt, with no added navigation queue.
file URLs passed through the initial/restore entries go through the same conversion; raw file requests triggered by the page itself are not authorized.

## Acceptance

Formal E2E: `packages/desktop/test/e2e/browser/files/browser-local-html-preview.test.ts`.
Existing regression: `packages/desktop/test/e2e/browser/files/browser-open-external-file-url.test.ts`.

| Scenario | Required assertions | Evidence |
| ------------------- | --------------------------------------------------------------- | ------------ |
| 中文/空格 HTML 路径 (Chinese/space HTML path) | the page's actual URL is the preview protocol, and the address bar shows the resolved file path | desktop security E2E |
| Relative resources | CSS, images, plain scripts, ES Modules and JSON fetch succeed | desktop security E2E |
| Out-of-bounds reads | file fetch/iframe, path traversal, symlinks, hidden files and forged signatures all fail | desktop security E2E |
| Hard link aliases | a hard link inside the preview directory pointing at a file outside the subtree fails to fetch (rejected for nlink > 1) | desktop security E2E |
| Handle boundary | HEAD returns only headers and length; directories and FIFOs are rejected without hanging; `.md` is typed correctly | desktop security E2E |
| Refresh/history | the page reloads, relative resources still work, and going back returns to the original preview address | desktop security E2E |
| Isolation | file pages in the default session and plain HTTP pages still load | desktop security E2E |
| External open | the preview page is restored to a file URL, still going through shell.openPath | external-open E2E |
| Navigation race | an earlier-started file check must not overwrite a later-started navigation | desktop security E2E |

### Verification record (2026-10-28)

- Full app acceptance passed on macOS / Electron 44.7.0; artifacts are in the run directory below.
- Windows/Linux not run yet; Node native path resolution and realpath are used, and the macOS results are not extrapolated.
- Web/mobile host no Electron webview and do not get this local-platform capability injected; their UI and remote-control protocol are unchanged this round.
- A standalone Electron scenario additionally verified that the default session's module/fetch is unaffected, that simulated out-of-directory content never reached the loopback collector, and that signatures from different controllers are not interchangeable.
- Manually reviewed and promoted on 2026-11-10, with independent and default replays passing; evidence: see [转正清单](../testing/e2e-business-scenarios.md#2026-11-10-人工复核与转正回放). No Docker / three-platform CI admission was added.

Full desktop security and external-open E2E: `packages/desktop/.e2e-artifacts/desktop-e2e-20261028143115506-p90003-1da21085337a8236`, both specs passing.

Reproducible security cases (local fixtures only, no model calls):

```bash
pnpm --filter @spark/desktop test:e2e -- --spec './test/e2e/browser/files/browser-local-html-preview.test.ts'
```

### Verification record (2026-11-16, ZP-20261105-09 hard link bypass fix)

- macOS / Electron 44.7.0: `browser-local-html-preview.test.ts` passed (including the new hard-link-alias assertions);
  `browser-design-mode`, `browser-design-page-tools` and `browser-open-external-file-url` passed in a combined run.
  In one of the combined runs, `browser-design-page-tools`'s BU-E2E-023 timed out; standalone and repeated combined runs passed,
  not yet attributed to this change; recorded as flaky, to be watched.
- Runtime comparison (temporary script, not committed): before the fix, a hard link inside the preview directory pointing outside the subtree returned 200 with the external content;
  after the fix it returns 403 and logs an `nlink=2` warning. Symlink, FIFO (non-blocking), missing-file and HEAD behaviors are unchanged.
- Windows/Linux not run. Windows dev/ino/nlink semantics are inferred from libuv's NT implementation, not verified on a real Windows machine.

### Verification record (2026-11-17, staging baseline, multi-link decision)

- The branch has been rebased onto `origin/staging` (`8ef505a287`); `browser-local-html-preview.test.ts` passes on that baseline (macOS / Electron).
- Multi-link files keep returning 403 (decision: see "多链接一律拒绝" (multi-link rejected outright) above); `node_modules` or target-insensitive files are not exempted.
- Run `pnpm build:cua` first, otherwise the `node-repl-host` build fails for missing `@spark/cua` artifacts (unrelated to this change).
