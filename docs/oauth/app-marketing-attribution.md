# App marketing attribution and telemetry

## Goal

Spark Desktop receives website marketing attribution from the unified OAuth callback, and carries the fixed top-level string field
in every App business telemetry event sent to `/api/v1/event/report`.
`marketing_params`。

## Callback protocol

The unified callback `zcode://oauth/callback` supports:

- `channel_id`
- `utm_source`
- `utm_campaign`

The three marketing parameters may be partially present; blank values are not saved. The App never accepts or maintains a marketing attribution expiry time.

## Lifecycle

```text
startOAuth
  -> pending(state, phase="awaiting-attribution-or-code")
       ├─ first attribution-only callback
       │    -> save the attribution
       │    -> pending(state, phase="awaiting-code-after-attribution")
       │         ├─ repeated attribution-only callback -> reject, never write twice
       │         └─ final authorization code callback -> clear pending -> token exchange
       ├─ final authorization code callback received directly -> clear pending -> token exchange
       ├─ startOAuth again -> clear the old pending -> create a new state
       └─ 5-minute timeout -> clear pending

local attribution record
  -> read on telemetry reporting
       ├─ read success -> marketing_params={...}
       └─ read failure -> one controlled warning + marketing_params={}, reporting continues
```

- A new valid promotion callback overwrites the old value as a whole.
- An attribution-only callback is an intermediate stage before final authorization; each OAuth state accepts at most one, and it never consumes the final authorization code callback.
- A repeated attribution-only callback must neither write the attribution twice nor extend the pending state's 5-minute lifetime.
- Re-initiating OAuth cancels the old state; the final authorization after attribution may only continue on the same unexpired state.
- A saved attribution never expires with time until a new attribution overwrites it or the local credentials are cleared.
- Compatible with the `{ params, expiresAt }` storage structure briefly used early on this branch: when reading, ignore
  `expiresAt`, keeping only the three marketing fields.

## Telemetry contract

Every event reported to `/api/v1/event/report` through `TelemetryCore`, including
`app_launch`, `app_daily_active`, and renderer business events, carries:

```json
{
  "marketing_params": "{\"channel_id\":\"douyin\",\"utm_source\":\"wechat\",\"utm_campaign\":\"summer_sale_2026\"}"
}
```

The field is kept even without attribution:

```json
{
  "marketing_params": "{}"
}
```

ARMS crash, performance, resource, and network observations are not `/api/v1/event/report` business telemetry,
so they carry no marketing attribution.

Reading the attribution credential is telemetry's additional context, never a reporting precondition. When the read throws, the original event is still sent,
with `marketing_params` as an empty object; within one `TelemetryCore` lifecycle, only one fixed redacted warning is logged through the service logger,
without the raw Error, stack, local paths, or credential backend details, avoiding high-frequency event spam and widening the privacy exposure surface.

## Review fix coverage

| Case ID       | Setup                      | Action                      | Assertions                                               |
| ------------- | -------------------------- | --------------------------- | -------------------------------------------------------- |
| OAuth-ATTR-01 | pending state has not received attribution | deliver an attribution-only callback | save once and enter `phase="awaiting-code-after-attribution"` |
| OAuth-ATTR-02 | the same state already received attribution | deliver the attribution-only callback again | reject and never overwrite the first attribution |
| OAuth-ATTR-03 | the same state already received attribution | deliver the final authorization code | clear pending and complete login |
| OAuth-ATTR-04 | the old state already received attribution | `startOAuth` again | the old state is invalidated; the new state can continue |
| OAuth-ATTR-05 | the same state already received attribution | deliver the authorization code after waiting over 5 minutes | reject with the state expired |
| OAuth-ATTR-06 | attribution credential read fails | telemetry reporting | keep sending with `{}`, warning only once |

## Storage boundary

The attribution is saved with the key `oauth:login_attribution`, encrypted through CredentialService into the App
global credential store. It is not isolated by provider, window, or workspace; local and remote workspace
windows share the same App attribution.
