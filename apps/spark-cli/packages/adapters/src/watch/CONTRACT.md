# live-config-watch

For the full spec see "Configuration" in `docs/mcp-async-tool-catalog-cache.md` and "Watch scope" in `docs/skills-live-catalog.md`.

Intent: an open session follows changes of the on-disk config, and the number of watchers is independent of the number of plugins and skills. The MCP config source and the Skill live directory share this one set, and each only writes its loader.

Invariants:

- The loader reads in full every time, and registers the files read or depended on this time (including missing ones) and the directories it only looks at the direct children of; it commits only when the result is adopted.
- The anchor is the nearest existing directory, and when missing it looks upward only within the boundary; depth 0, and nothing outside the boundary is watched.
- A file event only invalidates the entry, and after a 300 ms trailing debounce it re-reads serially; after a newly bound watcher is ready it reads once more. No polling, and no timeout decides the state. The only exception is watch setup: one binding (stat per anchor and waiting for the watcher to be ready/error) shares a 1-second total deadline (`WATCH_BIND_TIMEOUT_MS`), and an anchor that times out is cut off, stops being watched and logs one warn; the config content is still decided only by the full disk read.
- A watcher with the same anchor and the same identity (`dev:ino`, covering files, directory listing) stops watching after failing twice and logs one warn; errors both before and after ready are counted. The count is reset only by file events received by a watcher that has gone through one disk-read commit. It is retried after the identity changes or the entry is rebuilt. Stopping watching does not affect flush: it still re-reads in full.
- Binding timeout cut-off: within one binding the same anchor is stat-ed only once, and the multiple targets sharing it reuse the same result; an anchor whose stat times out stops being watched with a timeout mark, and later bindings no longer stat it; an anchor whose watcher is not ready or errored before the deadline stops being watched under the current identity; for anchors not yet processed this round after the deadline: those already being watched keep the original watcher and are stat-ed as usual next round, and the rest are cut off directly. A cut-off does not schedule a rebind and does not reset the count; the state follows the entry, and is retried after the entry is rebuilt.
- Callers in the same process with the same key share one entry; flush first when reusing; when the last view is released the watcher is closed.
- The plugin list only watches the commit points (the install record, the bundled shards, the config file) and the inline plugin files; the cache and the official plugin directory are read-only and not watched.
