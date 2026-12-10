# Coding Plan provider availability semantics

A Coding Plan provider's model menu visibility is determined by the provider state in `model-providers.json`:

- `apiKey` means a credential exists locally, not that Coding Plan entitlement is guaranteed.
- `enabled` means whether the provider is currently allowed into the Agent registry and model menu.
- `systemDisabledReason` is why the system turned it off; `enabled=false` with this field empty means the user turned it off manually.
- Z.AI / BigModel Coding Plan availability only checks whether the provider apiKey can successfully access `/api/biz/subscription/list`.
- Whether a Coding Plan subscription exists is no longer used to system-disable the provider; no subscription, a non-Coding-Plan subscription, or an expired subscription is handled by the detail page's plan list and upgrade entry.
- Z.AI Start Plan still separately checks whether the `data.plans` returned by `/api/v1/forge-plan/billing/balance?app_version=<SPARK_VERSION>` contains an active Start Plan.
- BigModel Start Plan, after login, validates `/api/v1/forge-plan/billing/balance?app_version=<SPARK_VERSION>` with the persisted Spark JWT; the entry is enabled as long as JWT authentication succeeds. The user can still disable it manually on the settings page.

## System disable reasons

- `coding_plan_not_authenticated`: Z.AI / BigModel Start Plan is not logged in or lacks login credentials.
- `coding_plan_not_connected`: BigModel Coding Plan is not connected or lacks authorization credentials.
- `coding_plan_auth_failed`: credentials exist but authentication failed.
- `coding_plan_not_entitled`: the Z.AI Start Plan credential is valid but has no active Start Plan; Z.AI / BigModel Coding Plan no longer writes this reason for missing subscription entitlement. BigModel Start Plan no longer uses the active plan field to decide enablement.

## Automatic recovery rules

The system only auto-recovers providers it disabled itself:

- With `enabled=false` and a `systemDisabledReason` value, a later successful check may automatically set `enabled=true` and clear the reason.
- With `enabled=false` and an empty `systemDisabledReason`, it counts as manually disabled by the user and must never auto-enable even after a later successful check.

## Entry state cache

The Model Providers left-side entry state is written to `~/.spark/v2/coding-plan-cache.json`, caching only entry availability, never the status card details.
The cache TTL is 24 hours, avoiding loading jitter when opening Model Providers while waiting for the Z.AI Start/Coding entitlement queries.

Cached data sources:

- Z.AI Start Plan: `https://forge.z.ai/api/v1/forge-plan/billing/balance?app_version=<SPARK_VERSION>` with `Authorization: Bearer <forgejwttoken>`; entry availability comes from `data.plans`, and the balance shows from `data.balances`.
- The Start Plan balance request must also carry `X-Device-Mid` (the `deviceMid` from `telemetry-state.json`); the server treats it as required and returns `400 {"code":3001,"msg":"parameter error"}` when missing, and the client judges it `unknown` and hides the Start Plan entry. Desktop host, remote `forge-server`, and CLI must all ensure it before the first query.the host's `deviceMid` already exists; see `docs/forge-endpoint-device-mid-header.md`.
- BigModel Start Plan: the BigModel OAuth callback stage no longer calls `tokenByAuthCode`; it directly calls `https://forge.z.ai/api/v1/oauth/token` with the one-time callback `code/state/redirect_uri` and `provider: "bigmodel"` to persist the Spark JWT; enablement checks and balance queries only read `forgejwttoken` to access `https://forge.z.ai/api/v1/forge-plan/billing/balance?app_version=<SPARK_VERSION>` with `Authorization: Bearer <forgejwttoken>`.
- Z.AI Coding Plan：`https://api.z.ai/api/biz/subscription/list`
- BigModel Coding Plan: the current environment's BigModel API base domain + `/api/biz/subscription/list`; production is `https://bigmodel.cn`, and `SPARK_ENV=test` is `https://bigmodel.cn`

Automatic refresh timing:

- After App launch, a background stale refresh; only runs when a Coding Plan provider already exists locally, never blocking startup.
- After `modelProviderService.getAll()` finishes the preset sync, a background stale refresh; never blocking the Model Providers first paint.

Forced refresh timing:

- OAuth login or re-login succeeds.
- After App launch restores the local login state.
- Clicking connect or refresh Coding Plan on the settings page.
- A refresh triggered after a purchase or upgrade completes.
- Logging out, unlinking, or clearing the API key immediately writes the unavailable state.

API failures or unknown returned states never overwrite the old cache. The input box's model menu never requests the entitlement APIs directly; it only consumes the provider's `enabled`, endpoint,
model, and local state.

Status card details stay as-is and are never written to this persistent cache:

- Z.AI / BigModel Start Plan balance: `https://forge.z.ai/api/v1/forge-plan/billing/balance?app_version=<SPARK_VERSION>`; one response carries both `plans` and `balances`, and the deprecated `billing/current` must never be requested first.
- Z.AI / BigModel quota：`/api/monitor/usage/quota/limit`

## Z.AI / BigModel dual-entry display

Z.AI Coding Plan and Z.AI Start Plan display side by side in Model Providers:

- `Z.AI - Coding Plan` accesses `/api/biz/subscription/list` with the provider apiKey; business success keeps it enabled.
- `Z.AI - Start Plan` accesses the Start Plan billing balance API with the Spark JWT; only an active Start Plan in `data.plans` can auto-enable it.

BigModel Coding Plan and BigModel Start Plan use the same entry semantics:

- `BigModel - Coding Plan` accesses the current environment's BigModel API base domain + `/api/biz/subscription/list` with the provider apiKey.
- `BigModel- Coding Plan` uses the Spark JWT persisted at the BigModel OAuth callback stage, accessing the Start Plan billing balance API with `Bearer <forgejwttoken>` like Z.AI Start/Coding; the enabled state is decided by JWT authentication success, never by a second exchange with the BigModel access token at the balance query stage.
