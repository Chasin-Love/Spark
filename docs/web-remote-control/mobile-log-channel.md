# Mobile log channel (mobile-log / mobile-log-pull)

In remote-control scenarios, the phone app's (KMP) logs travel over the paired relay connection to the desktop for troubleshooting. There are two capabilities:

- **Live upload**: the phone actively pushes `mobile-log` frames; the desktop writes them to per-device, per-session files.
- **On-demand pull**: the desktop sends `mobile-log-pull-request`; the phone replies with cursor-paged `mobile-log-pull-response` shards; the desktop exports a single JSONL file.

All messages are ordinary remote-control app payloads (distinguished by `forge_type`) over the existing encrypted relay channel, with no new connections. The schema is defined in `packages/shared/src/web-remote-relay/mobileLog.ts`; the desktop validates incoming payloads with `parseWebRemoteControlAppPayload` and drops invalid ones outright. The schema is not strict: extra fields are ignored, so newer phone versions can extend it freely.

## Shared structure

`MobileLogEntry` (shared by push frames and pull shards):

| Field     | Type                                     | Description                                                        |
| --------- | ---------------------------------------- | --------------------------------------------------------- |
| `ts`      | int > 0                                  | Phone-side event time, epoch milliseconds                          |
| `level`   | `"debug" \| "info" \| "warn" \| "error"` | Any other value rejects the whole frame                            |
| `name`    | string <= 200, optional                  | Structured event name                                              |
| `tag`     | string <= 100, optional                  | Module / tag                                                       |
| `message` | string <= 4000, optional                 | Body, truncated on the phone first. **The phone must redact first** (tokens, phone numbers, etc.) |

## Live upload: `mobile-log` (phone → desktop)

```json
{
  "forge_type": "mobile-log",
  "device": {
    "id": "install-uuid",
    "name": "Pixel 8",
    "platform": "android",
    "appVersion": "1.2.0"
  },
  "sessionId": "app-launch-uuid",
  "events": [{ "ts": 1761184800000, "level": "info", "tag": "rc", "message": "paired" }]
}
```

- `events` carries 1..100 entries per frame. The phone batches on its own (flush every 1s or 50 entries recommended); the desktop sends no ack.
- `device.id` (1..128) is used as the device directory name; when absent, the device name and platform from the pairing-time `mobile-view-state` are used.
- `sessionId` (1..128) marks one app launch. The same session writes to the same file set; when absent, the desktop's remote-control session sid is used.
- When the desktop's write queue exceeds 500 frames, new frames are dropped and a single warn is logged.

### File locations

```
~/.spark/v2/logs/mobile/<设备>/<YYYY-MM-DD>_<会话>.jsonl
                                 <YYYY-MM-DD>_<会话>.1.jsonl   # 滚动分片
```

- Device and session names are filename-sanitized: only `[A-Za-z0-9._-]` is kept, at most 64 characters.
- The first line of each new file is a header: `{"kind":"mobile-log-file","openedAt",...,"device","mobileSessionId","desktopSession","windowId"}`. Then one entry per line: `{"time":ISO,"ts","level","tag","name","message"}`.
- Files roll after 4 MiB. When a single device directory exceeds 32 MiB, the oldest files are deleted by mtime. Files older than 14 days are cleaned up on the process's first write.
- The directory sits under `logs/`, so the zip produced by Help → "Export Logs" (「导出日志」) automatically includes the last 3 days of phone logs.

## On-demand pull

### Request `mobile-log-pull-request` (desktop → phone)

```json
{
  "forge_type": "mobile-log-pull-request",
  "requestId": "mobile-log-pull-<uuid>",
  "sinceTs": 1761098400000,
  "untilTs": 1761184800000,
  "minLevel": "info",
  "keyword": "relay",
  "maxEntries": 200000,
  "cursor": "opaque",
  "acceptEncodings": ["gzip"]
}
```

| Field                 | Description                                                  |
| --------------------- | ------------------------------------------------------------ |
| `requestId`           | 1..128, shared by all shards of one pull                     |
| `sinceTs` / `untilTs` | Closed event-time interval, optional                         |
| `minLevel`            | Level floor debug < info < warn < error, optional            |
| `keyword`             | <= 200, case-insensitive substring match over name/tag/message, optional |
| `maxEntries`          | 1..1,000,000. On overflow the newest entries are kept and the response marks `truncated` |
| `cursor`              | <= 256. Absent on the first shard; on continuation it carries back the previous shard's `cursor` verbatim |
| `acceptEncodings`     | Compression formats the desktop can decode, currently only `gzip`. The phone may ignore it and reply in plaintext |

The desktop menu's default request is: last 24 hours, all levels, `maxEntries=200000`.

### Success shard `mobile-log-pull-response` (phone → desktop)

Shared fields:

| Field           | Description                                           |
| --------------- | ----------------------------------------------------- |
| `requestId`     | Matches the request                                   |
| `success`       | `true`                                                |
| `totalMatched`  | Total matches after filtering, before truncation      |
| `returnedCount` | Cumulative returned count including this shard        |
| `hasMore`       | Whether another shard follows                         |
| `cursor`        | Required when `hasMore=true`, <= 256                  |
| `truncated`     | Optional; true when the result was truncated by `maxEntries` |
| `sources`       | <= 8 entries, each <= 64, e.g. `["memory-ring","log-files"]` |

The shard body is one of two forms:

- **Plaintext**: `"entries": MobileLogEntry[]`, at most 100 entries.
- **gzip**: `"encoding": "gzip"`, `"data"`, `"entryCount"`.
  - `data` is base64(gzip(UTF-8 JSON array `MobileLogEntry[]`)), at most 700,000 characters.
  - `entryCount` is the decompressed entry count (<= 2000); the desktop validates it.
  - At most 8 MiB after decompression.
  - Only allowed when the request's `acceptEncodings` includes `gzip`.

A single relay physical frame caps at 1 MiB. The gzip shard's base64 cap of 700k leaves headroom for the envelope.

### Error response

```json
{
  "forge_type": "mobile-log-pull-response",
  "requestId": "…",
  "success": false,
  "reason": "busy",
  "error": "…"
}
```

`reason` <= 64, `error` <= 2000. When `reason` is `unsupported-action` the desktop prompts to upgrade the app; all other values show a uniform "The phone returned an error" (「手机端返回错误」).

### Sequencing and backpressure

1. The desktop sends the first shard request (no cursor) and starts a 30s per-shard timeout.
2. The phone returns one shard. The desktop decodes it and writes it to the file, and only **after the write completes** sends the next shard request (same requestId, carrying back the cursor).
3. The pull ends at `hasMore=false`. The file's last line is a summary: `{"kind":"mobile-log-pull-summary","entryCount","totalMatched","shardCount",...}`.

Defenses:

- Only one pull per connection at a time. Triggering again shows a "Pull in progress" (「正在拉取」) notice.
- A single pull caps at 5000 shards; hitting the cap is treated as truncation.
- Responses with the same requestId received while the desktop is still processing the previous shard are treated as duplicates and dropped. Shards arriving late after a timeout or cancel are also dropped.
- When the remote-control connection stops or errors, any in-flight pull fails immediately.

### Compatibility and degradation

When the phone does not support pulling, in descending priority:

1. Reply `app-error`: `{"forge_type":"app-error","requestId":"<the request's requestId>","reason":"unsupported-action","error":"…"}`. **Recommended**; the desktop immediately shows "The phone's app version does not support log pulling" (「手机端版本不支持日志拉取」).
2. Reply `success:false` with `reason:"unsupported-action"`; the effect is the same.
3. Do not reply at all (old versions ignore unknown payloads): the desktop reports a timeout after 30s.

## Desktop entry points and export

- Remote-control panel: when a phone is connected, the connection card (device row) has a "Pull phone logs" (「拉取手机日志」) button, wired to the desktop command `DesktopCommandIds.PullMobileLogs`. Since 2026-10-28 this is the only user entry point; the same-named items in the Help menus (macOS native menu bar, Windows/Linux workspace help button) have been removed.
- Target connection: prefer the current window's paired remote-control connection, then any paired window. When no paired connection exists, a dialog explains the situation.
- Export file: `~/.spark/export-log/mobile-logs-<device>-<YYYYMMDD-HHmmss>.jsonl`. On completion a dialog gives the file path and the live-log directory, with an "Open containing folder" (「打开所在文件夹」) action.
- The file is created only when the first shard of valid data arrives (or the pull ends successfully), opened exclusively, and never overwrites an existing file.
- On mid-pull failure: if entries were already written, keep the partial file and say so in the dialog; if nothing was written, delete the file.

### Desktop logging

Pull logging uniformly uses the `[web-remote-control]` prefix with keyword `forge_rc_log_pull`:

- `[web-remote-control] forge_rc_log_pull_start`: pull started, carrying `window`, `since_ts`, `until_ts`, `max_entries`.
- `[web-remote-control] forge_rc_log_pull_result`: pull ended; info on success, warn on failure. Fields: `request_id` (on success), `outcome` (`ok` / `error`), `error_code`, `error_msg`, `duration_ms`, `bytes` (bytes written to the file, including header and summary), `entries`, `shards`, `compressed_shards`, `truncated`, `file` (file name only).

## Code locations

| Area            | File                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------- |
| Schema / limits | `packages/shared/src/web-remote-relay/mobileLog.ts`                                      |
| Live persistence | `packages/desktop/src/main/web-remote-relay/mobileLogSink.ts`                           |
| Pull orchestration | `packages/desktop/src/main/web-remote-relay/mobileLogPull.ts`                         |
| Export and dialog | `packages/desktop/src/main/web-remote-relay/mobileLogPullExport.ts`                    |
| Routing integration | `packages/desktop/src/main/webRemoteControlManager.ts`: `routePayload`, `pullMobileLogs` |
| Panel entry     | `packages/ui/src/web-remote-control/WebRemoteControlDialog.tsx`                          |
