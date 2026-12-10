# Spark Endpoint Client Language Header

## Background

Spark endpoint requests' `X-Client-Language` used to come from the process's `Intl.DateTimeFormat().resolvedOptions().locale`.
When the App is launched from Finder/Dock, the process has no `LANG`, and Node ICU falls back to `en-US`; even with `LANG`, it only represents the system language,
not following the UI language setting. The result was that requests like `billing/balance` and `client/configs` still sent `en-US` under a Chinese UI.

`marketing/touch` is unaffected: the UI passes `useForgeIntl().locale` as a parameter to the service, which writes that header explicitly,
overriding `NodeApiClient`'s default value.

The value is the UI language's BCP-47 value: `zh-CN`, `en-US`, `ja-JP`, `ru-RU`, `ko-KR` (see [UI languages](i18n/ui-locales.md)).
The header does not degrade to zh/en; only body fields, links and webview parameters with zh/en-only content use `toZhOrEnLocale`.

## State Owner

The owner of the live UI language is UI state; Main receives it immediately through `SetApplicationLocale` and keeps it in
`currentApplicationLocale` (the menu, tray etc. already use it). `setting.json`'s `locale` is only for restart recovery:
writes are async and failures do not block the UI, so it cannot be the source for live requests.

```text
UI locale ──immediately──> Main.currentApplicationLocale (live owner)
   │                  ├─ Main's own requests: client/configs gray rollout, help config
   │                  ├─ spawn Host: InitLocal.locale (initial value)
   │                  └─ on change: post application-locale-changed to all window Hosts
   │                        └─ Host in-memory clientLocale ──read synchronously──> NodeApiClient default source header
   └─async, can fail──> setting.json (restart recovery)
```

## Rules

- The Host only reads the in-memory value, no I/O; language reads cannot affect request cancellation or timeouts.
- InitLocal and change messages go through the same utility process port, arriving in send order; the initial value cannot overwrite a newer change.
- At startup Main first reads the persisted language (falling back to the system language when missing), then starts the client/configs gray-rollout prewarm,
  so prewarm requests do not carry the default language into the 1-hour cache.
- A caller's explicitly passed `X-Client-Language` still wins (`marketing/touch` behavior unchanged).
- When the Host has not received an InitLocal language, it first uses the `setting.json` persisted UI language read asynchronously at startup;
  only with neither does it fall back to the original `Intl` rule, never blocking requests.
- Requests bypassing `NodeApiClient` must also carry the UI language:
  - Telemetry `/api/v1/event/report`: `TelemetryCore` injects `resolveClientLanguage` (Main's `currentApplicationLocale`),
    overriding the renderer context's `clientLanguage` at send time, with body `client_language` equal to the header.
    Previously the renderer context took the `Intl` system language, still sending `zh-CN` when the UI chose English.
  - Off-peak `/api/v1/off-peak/*`: `offPeakServerClient` receives the same `resolveClientLanguage` as `NodeApiClient`.
  - Remote-control `/api/v1/remote/notification/status`, `notification/events` and V2 device registration: Main calls `fetch` directly,
    passing `currentApplicationLocale` via `getClientLanguage`; when unavailable, the header is omitted rather than guessing the system language.
  - Main's help config and `client/configs` gray rollout: `getClientLanguage` is `currentApplicationLocale`.
- The Agent's (`apps/spark-cli`) model requests and provider endpoint routing config GET: the local Host writes
  `resolveClientLanguage()` into `SPARK_CLIENT_LANGUAGE` when spawning the Agent; the Agent prefers it and falls back to `Intl` when absent
  (rules in `apps/spark-cli/docs/design/v2/model/README.md`). It is only read at spawn, so after switching the UI language,
  the next started Agent process picks it up. Previously the Agent took the process `Intl`, fixed to `en-US` on Dock launches.
- Remote `forge-server` (SSH/WSL/Docker) gets no injection and keeps the original `Intl` behavior; remote sync is designed separately.

## Test Coverage

E2E: `packages/desktop/test/e2e/settings/general/settings-client-language-header.test.ts`. It uses `x-request-id` to
distinguish Host (`NodeApiClient`) and Main (Electron `net`) `client/configs` requests.

| Case   | Scenario                                                           | Assertion                                                      |
| ------ | -------------------------------------------------------------------- | -------------------------------------------------------------- |
| CLH-01 | Persist `en-US` (different from the startup default `zh-CN`), then restart the App | Both startup prewarm and Host requests carry `en-US` |
| CLH-02 | The second window's Host fails to write `setting.json`; switch to `zh-CN` in that window's settings page | New requests from both windows' Hosts and Main carry `zh-CN`; the disk still has `en-US` |
| CLH-03 | Switch the settings page to `ja-JP`, `ru-RU`, `ko-KR` in turn   | New Host and Main requests carry the corresponding value; community links open the English channels |

Constraints E2E cannot reliably guard:

- The InitLocal initial value: when the renderer mounts it syncs the language to Main, which pushes to the Host, so post-mount requests show no difference (verified by reverse modification).
  Delivery is covered by `desktopWindowLifecycle.test.ts`; Host message validation by `hostMessagePortGuard.test.ts`.
- Prewarm later than reading the persisted language: there are two more `await`s before the prewarm reads the language, so under normal timing the startup read finishes first and the race cannot be reproduced (verified by reverse modification);
  it is guaranteed only by the call order in `main/index.ts`.
- Receiving a change during Host initialization: likewise masked by the post-mount sync (inferred, not verified). The order is guaranteed by "message handling assigns synchronously before any `await`".
- Pushing only to the initiating window's Host: other windows' renderers also each sync to Main after receiving the language broadcast, so user-visible behavior is unchanged (inferred, not verified).

## Not Covered

- Requests initiated by a remote `forge-server`.
- The language source of telemetry, off-peak and remote-control notifications has no E2E guard (the E2E fixtures do not cover these endpoints).
- Agents started by desktop-attached remote Hosts (SSH/WSL/Docker): the remote resident daemon is shared by multiple Desktops,
  with no Desktop→Agent language channel, so it still takes the remote `Intl`; a new sync protocol is needed, designed separately.
- standalone Built-in downloads still take `Intl`.
