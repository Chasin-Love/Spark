# Desktop OAuth polling sign-in

## Goals

Z.AI and BigModel Desktop sign-in no longer treat `forge://oauth/callback` as the only completion path. The App uses the Spark
backend's existing short-lived OAuth flow, polling the flow state after authorization completes in the browser; the deep link remains as a compatibility path.
The polling interface's `provider` is `zai` or `bigmodel`; the two share the flow lifecycle, but the `ready` credential fields differ by provider.
After BigModel creates a flow, the App changes the callback in the authorize URL to the official site's legacy relay page
`https://forge.z.ai/app/oauth/login` (the test environment uses the corresponding test site); the relay page keeps forwarding `authCode/state`
to `forge://oauth/callback`; the polling flow in the Host is kept at the same time.

## Sequence

```text
Desktop App                 Spark Backend                 Browser / Z.AI
    | POST /oauth/cli/init        |                              |
    |---------------------------->|                              |
    | flow_id + authorize_url     |                              |
    |<----------------------------|                              |
    | open authorize_url --------------------------------------->|
    |                             |<---------- OAuth callback ---|
    | GET /oauth/cli/poll/:id     |                              |
    |---------------------------->|                              |
    | pending / ready / failed    |                              |
    |<----------------------------|                              |
    | persist once + refresh UI   |                              |
```

BigModel dual path:

```text
BigModel Browser
    | authCode/state
    v
Spark Website /app/oauth/login -----> spark://oauth/callback -----> Desktop deep link
                                                                    |
Desktop Host ---------------- GET /oauth/cli/poll/:id --------------+
```

Desktop carries the compile-time `app_version` when building the official-site relay URL. Website only enables the polling bridge without automatic deep link for valid versions strictly greater than `3.9.1`;
for `3.9.1` itself, lower versions, and missing or invalid versions, it
keeps using the original automatic deep link, so old App versions without polling completion ability do not get stuck in a mid-login state.

When logins are started in quick succession, the later request owns the flow; an init response sent earlier but returned later is stale and must not overwrite the new flow:

```text
App                  init A                  init B                  Host pending
 | start A ------------>|                                              |
 | start B ---------------------------------->|                         |
 |                         |<---- A returns    |                         |
 |                         |      stale, drop  |                         |
 |                         |                   |<---- B returns          |
 |                         |                   |------------------------>| flow B
```

## Contract and boundaries

- The App generates a 32-byte random `poll_token` for each login, sent only via `Authorization: Bearer`,
  never written to logs, settings or URLs.
- The `flow_id`, `expires_at`, `server_time` and `poll_interval_sec` returned by `init` are kept only in Host memory.
- The App only accepts an HTTPS `authorize_url`, an `expires_at` not yet expired on the server clock, and a
  `poll_interval_sec` of at least 1 second and less than the flow's remaining lifetime; abnormal server responses terminate immediately without opening the external address.
- The Root resident layer queries pending flows in the Host; with no pending flow it must not produce network requests.
- Only `zai` and `bigmodel` use polling; extension providers still follow the original deep link flow and do not start Root idle polling.
- BigModel's browser callback uses the official site's `/app/oauth/login?redirect=forge://oauth/callback`; it must not directly show
  `/oauth/cli/callback/bigmodel`'s success or failure page; changing the callback address does not cancel Host polling.
- `pending` keeps querying at the server interval; `ready` persists atomically once and ends; `failed`, expiry, cancellation or
  business errors end the current flow.
- Adjacent polling intervals use the Host monotonic clock; system time rollback cannot block the next query after expiry.
- The flow's remaining lifetime is computed on the server clock; rules: see [本机时钟偏差](#本机时钟偏差). The Host timer clears the flow at the earlier of the remaining lifetime
  and the five-minute cap (monotonic clock); later polling reports expiry, and late callbacks are treated as invalid by state.
  System time jumps do not change the expiry. This split of duties neither lets expired responses through nor replaces the server's absolute deadline with a fixed TTL.
- Unknown poll status, wrong field types or a missing token for the provider fail as protocol errors, without throwing JS type exceptions.
- `OAuthService` is the sole owner of login completion. deep link and polling results are processed serially in the order they arrive at the service,
  validation, token exchange/normalization and persistence all within the same completion boundary. Once the earlier path succeeds, the later path is no longer validated or exchanged;
  when the earlier path fails, the other path that has already arrived continues independently and must not reuse the failed Promise.
- When another completion path is pending, a failure must wait for its result; if the other succeeds, the earlier failure is ignored. A deep link failing alone
  does not cancel a valid polling; polling's terminal error ends the flow only when there is no usable candidate or all candidates have failed.
- The callback's `channel_id`, `utm_source` and `utm_campaign` are handled separately from the login result: the current flow's callback still saves
  the parameters; after polling succeeds first, a late callback with the same state still keeps its attribution within the original 30-second dedup window, but no longer parses the auth code
  or requests a token. Callbacks with a wrong state, cancelled or already replaced by a new flow must not be written. Existing authorize URL parameters,
  `app_version`, redirect and state passing rules are unchanged.
- Only results still belonging to the current pending flow may be persisted; after cancellation or switching logins, old HTTP results (including 4xx)
  must not clear the new flow or overwrite a completed login.
- Before a new login starts, cancel the old local pending flow; a user cancellation also discards an init response that has not returned. The current backend has no
  cancel interface; cancellation only stops the App's queries, and the backend flow relies on TTL expiry.
- Web `/remote`, shared-host attachment, session/task realtime and replayable recovery paths are unchanged.

## 本机时钟偏差

`expires_at` is an absolute time on the server clock (Unix seconds). The server-side flow lifetime is 300 seconds; after expiry, poll returns
HTTP 400, `code 3004` (`invalid_flow`). Subtracting `expires_at` from local `Date.now()` folds the local clock skew
into the remaining lifetime: when the local clock is X seconds fast, only `300 − X` seconds remain, and at about 298+ seconds fast every init is judged invalid,
and the user cannot log in (there was a real instance of a Windows clock 394 seconds fast).

The init response's `data` carries `server_time` (the server's current time, Unix seconds), on the same server clock as `expires_at`.
The `Date` response header is not part of the interface contract; clients do not read it.

```text
init 响应 data：expires_at + server_time（同一服务端时钟，Unix 秒）
  剩余寿命 = (expires_at − server_time) 秒   ← 本机偏差被抵消；未返回数值 server_time 时退回本机时间
  Host 定时器 = min(剩余寿命, 5 分钟)         ← 单调时钟；到期清除 flow，系统时间跳变不影响
服务端：  过期后 poll 返回 400 / 3004          ← 最终判定，按 4xx 终态结束 flow
```

- The server documentation's formulation is "compute the offset first, then the countdown": `偏移 = server_time − 本机收到时刻` (offset = server_time minus local receive time),
  `本机到期 = expires_at − 偏移 = 本机收到时刻 + (expires_at − server_time)` (local expiry). The client shows no countdown,
  it only starts a timer from the remaining lifetime; both formulations give the same result.
- Local timing starts when the response is received, one network one-way delay behind the server; the server's 3004 is the backstop.
- The monotonic clock may pause during system sleep; after wake, the server's 3004 ends an already-expired flow.
- An init already expired on the server clock (`expires_at ≤ server_time`) is still rejected.
- Old servers that do not return `server_time` fall back to local time, i.e. the pre-fix behavior: users with fast local clocks still fail in such environments.
- The same rules apply to Host (including server form), CLI and Web `/remote` browser sign-in.

## Acceptance scenarios

- When the Z.AI or BigModel deep link does not return, polling `ready` can still complete login and the existing Coding Plan refresh.
- When the deep link completes first, polling stops; when polling completes first, the late deep link is ignored.
- After user cancellation, starting a new login, flow `failed` or flow expiry, nothing is persisted.
- When two flows start in quick succession, the later flow stays valid, and late old init/poll responses must not overwrite it.
- BigModel uses the original official-site relay page for deep link compatibility while keeping the polling flow.
- Login still completes when the local clock is 394 seconds faster than the server; an init already expired on the server clock is still rejected at start.
- After the system time jumps forward or backward, the flow keeps querying at the server interval and completes with the server result.

### Dual-path race regression

```text
回调 / poll 响应 → Host 完成队列 → 校验与兑换 → 保存一次
                          ├─ 成功 → 后续候选跳过（归因仍保留）
                          └─ 失败 → 下一个候选独立校验与兑换
```

- Both arrival orders are covered: first-arriving succeeds, first-arriving fails then the other succeeds, and both fail.
- A later candidate must not start parsing the auth code or normalizing the token before the earlier candidate completes.
- Attribution parameters arriving while the callback waits, or after polling succeeds, are all kept; old flow parameters must not overwrite the new flow.
- The service layer verifies micro-timing with controlled Promises; desktop E2E uses real Host HTTP and preload callbacks to verify that after failure fallback
  the UI succeeds with no login-failure prompt. Mobile remote adds no new OAuth entry and does not modify the continuous/replayable path.

### Callback cancellation and error attribution

- A received callback that becomes invalid due to cancellation or a new flow returns `null`; Root silently ignores it, without updating the user, success state or an error prompt.
- When both paths fail, each caller receives its own path's original error; waiting for the backup path must not overwrite the first path's diagnostics.
- The 30-second dedup window after success is judged by when the callback entered the service. Callbacks received during pending or within the window
  do not lose attribution for queuing beyond the window; callbacks newly received after the window closes are still rejected. Cancellation and new-flow isolation take priority over this rule.

```text
窗口内收到回调 → 入队 → 等待超过 30 秒 → 仍保存归因
窗口结束后收到新回调                  → 拒绝
取消 / 新 flow → 旧回调返回 null → Root 忽略
```
