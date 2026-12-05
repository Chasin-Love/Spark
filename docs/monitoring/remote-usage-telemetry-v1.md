# Remote scenario usage telemetry V1

> Status: implemented

## Goals and definitions

This telemetry answers the following product questions:

- How many users successfully use SSH, WSL, Docker and Server remote workspaces.
- How many users successfully use the phone Web Remote Control.
- The conversion of Web Remote Control from entry exposure, start and pairing to the workspace bridge.
- How many desktop devices the above scenarios involve.

User UV is deduplicated by the `/event/report` common field `user_id` first; when not signed in it falls back to deduplication by
`device_mid`. The desktop device count is deduplicated by `device_mid` only. The penetration rate denominator uniformly uses the same-definition UV of
`app_daily_active`.

V1 does not count physical phone devices, nor SSH hosts. The former lacks a stable, compliant device identifier, and the latter would introduce
remote host identity and privacy risk.

## Architecture boundary

```text
Desktop renderer               Desktop main / manager              Telemetry core
       |                                  |                               |
       | remote connect / web entry       |                               |
       |--------------------------------->|                               |
       |                                  | terminal lifecycle result     |
       |                                  |------------------------------>|
       |                                  | 仅低基数字段 + 公共身份字段     |
       |                                  |                               |

Mobile Web -- replayable RPC --> relay/main passthrough --> shared desktop host
                 不新增 reporter         不解析 rpc-frame       bridge 成功后由桌面上报
```

- The desktop main reports only at the terminal state of the existing connection, pairing and host attachment lifecycle, and carries no session/task
  business state.
- The phone Web keeps using `web-remote-replayable`; the desktop keeps using `desktop-continuous`, and telemetry must not change
  the recovery semantics of the two message chains.
- The external relay does not parse `rpc-frame`, and the Web bundle adds no separate reporter.
- Remote workspace remote control keeps using the shared-host attachment, and creates no new Agent runtime, local host or remote
  session。
- Telemetry failures must be best effort, and must not block connection, pairing or the bridge.

## Event definitions

All events report low-frequency lifecycle terminal states in full. `event_extra_detail` allows only the fields in the table below, and all values are strings.

### `remote_workspace_connect_result`

Trigger: when a user-initiated remote workspace connection reaches a success or failure terminal state in the desktop main.

| Field             | Allowed values                      | Description |
| ----------------- | ----------------------------------- | ------------------------ |
| `result`          | `success` / `failure`               | connection result |
| `remote_kind`     | `ssh` / `wsl` / `docker` / `server` | remote type |
| `connect_trigger` | `new` / `reconnect` / `restore`     | new, user reconnect or startup restore |
| `error_category`  | see error categories; empty string on success | low-cardinality failure category |

Currently startup restore only restores disconnected tabs and does not connect automatically, so V1 produces no `restore`; this enum is reserved for a later real automatic
restore, and a tab restore must not be recorded as a connection.

### `web_remote_control_entry_view`

Trigger: when the user clicks the Web Remote Control entry and opens the dialog.

| Field            | Allowed values                                 | Description |
| ---------------- | ---------------------------------------------- | -------------------------------------- |
| `workspace_kind` | `local` / `remote`                             | current desktop workspace type |
| `remote_kind`    | `ssh` / `wsl` / `docker` / `server` / empty string | reported when it can be parsed from the unified workspace identity |

### `web_remote_control_start_result`

Trigger: when the desktop main handles an explicit start or re-pair request and reaches a terminal state.

| Field            | Allowed values                                 | Description |
| ---------------- | ---------------------------------------------- | ------------------------------------------ |
| `result`         | `success` / `failure` / `cancelled`            | terminal state of an explicit start or re-pair; `cancelled` is only for compatibility with historical data |
| `workspace_kind` | `local` / `remote`                             | target workspace type |
| `remote_kind`    | `ssh` / `wsl` / `docker` / `server` / empty string | reported when it can be parsed from the unified workspace identity |
| `error_category` | see error categories; empty string when not a failure | low-cardinality failure category |

Automatically restoring an existing remote-control runtime is not part of the explicit start funnel, and produces no such event.
The current Desktop start and refresh chain no longer pops a native confirmation, so it produces only `success` / `failure`; the schema keeps
`cancelled` only for compatibility with historical events or other platform implementations that can cancel, and it must not count toward the failure rate.

### `web_remote_control_pair_result`

Trigger: when the desktop receives a pairing terminal state change from the relay.

| Field            | Allowed values                                 | Description |
| ---------------- | ---------------------------------------------- | --------------------------------------- |
| `result`         | `success` / `failure`                          | pairing result |
| `pair_kind`      | `initial` / `reconnect`                        | first pairing in the current manager lifecycle, or a later reconnect |
| `workspace_kind` | `local` / `remote`                             | target workspace type when remote control was started |
| `remote_kind`    | `ssh` / `wsl` / `docker` / `server` / empty string | reported when it can be parsed from the unified workspace identity |
| `error_category` | see error categories; empty string on success  | low-cardinality failure category |

Repeated notifications of the same transport state are not reported repeatedly; entering paired again from a disconnected state is recorded as `reconnect`.

### `web_remote_control_bridge_result`

Trigger: when the phone requests opening a workspace bridge and the shared-host attachment is established successfully or fails.

| Field            | Allowed values                                 | Description |
| ---------------- | ---------------------------------------------- | ------------------------- |
| `result`         | `success` / `failure`                          | bridge result |
| `workspace_kind` | `local` / `remote`                             | target workspace type |
| `remote_kind`    | `ssh` / `wsl` / `docker` / `server` / empty string | remote target type; empty for local |
| `entry_kind`     | `home` / `task`                                | open the workspace home or a specified task |
| `error_category` | see error categories; empty string on success  | low-cardinality failure category |

A bridge success is the main definition of "actually using Web Remote Control". A pairing success without opening a workspace does not count as an actual-use
user.

## Error categories and privacy

`error_category` allows only:

- `auth`
- `connect`
- `deploy`
- `host_start`
- `attach`
- `relay`
- `unknown`

The classifier may read error codes or error messages locally, but uploads only the enum value. No event may upload:

- `workspacePath`
- `workspaceIdentity`
- `remoteSessionId`
- SSH host, username or port
- Docker container
- WSL distro
- Raw error messages or error stacks

## Metric calculation

| Metric | Calculation |
| ----------------------------- | --------------------------------------------------------------------------------------- |
| SSH users | in `remote_workspace_connect_result`, `result=success && remote_kind=ssh`, deduplicated by actor |
| Users per remote type | same as above, grouped by `remote_kind` and deduplicated by actor |
| Web Remote Control users | in `web_remote_control_bridge_result`, `result=success`, deduplicated by actor |
| Web Remote Control usage rate | Web Remote Control users / `app_daily_active` actor UV of the same period |
| Desktop device count | target success events deduplicated by `device_mid` |
| Funnel conversion | entry view → start success → pair success → bridge success, each by actor UV of the same period |

The actor query rule is: when `user_id` is non-empty use `user_id`, otherwise `device_mid`. The client adds no
`actor_id` field, and does no cross-event UV deduplication.

## State ownership and implementation location

| State / fact | Owner | Telemetry location |
| --------------------------- | ------------------------------------------------ | ----------------------------- |
| remote workspace connection terminal state | desktop remote IPC / session manager | before the IPC returns success or failure |
| Web Remote Control entry exposure | desktop renderer | the dialog open action |
| explicit start terminal state | desktop remote IPC | terminal state of the start/reset request |
| relay pairing state | WebRemoteControlManager | transport state transition |
| workspace-scope Host attachment | WebRemoteControlManager + shared-host attachment | bridge attachment terminal state |
| user and desktop device common fields | TelemetryCore | existing `/event/report` common fields |

## Case planning and pruning

Must cover:

- Field stability for success and failure of SSH/WSL/Docker/Server new connections.
- reconnect explicitly carries `connect_trigger=reconnect`, and an ordinary connection defaults to `new`.
- Entry, start and bridge events for local and remote workspaces.
- First paired and reconnect paired after a disconnect.
- An attachment failure produces only an allowed error category, and leaks no target information.
- A telemetry report failure does not change the original business return value.

Pruning in this phase:

- No new conversation/session E2E; this feature changes no conversation state semantics or protocol.
- V1 does not count phone devices, remote hosts, logical session concurrency or connection duration; logical session concurrency and observable connection duration are taken over by
  [Remote workspace connection ARMS custom events](./remote-usage-arms-telemetry.md); the ARMS `active_target_count` is only a masked diagnostic and is not equivalent to the remote host count.
- Do not forge connection events for the disconnected tabs of startup restore.
- Add no telemetry in the relay, the Web bundle or `rpc-frame`.
