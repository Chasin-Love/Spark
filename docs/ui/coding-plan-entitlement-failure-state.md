# Coding Plan Entitlement Failure State

## Background

The Model Provider settings page's Z.ai / BigModel Start Plan and Coding Plan content areas query entitlement state through `useUsageEntitlement`. Previously, if the query promise hung under Windows networking, proxy or system certificate chains, the Plan Card stayed at `Checking` forever, leaving the user unable to tell loading from failure.

## Design

- The Plan Card gets no whole-card skeleton and no new visual hierarchy.
- The entitlement query must have a frontend timeout boundary; on timeout it reuses the existing `unavailable` state, showing "获取失败 / Fetch failed".
- With an existing cache and a silent refresh timeout, keep the cached snapshot, only exit loading and log the error, so network jitter does not briefly blank a usable plan.
- On a cacheless first-query timeout, clear the snapshot and enter the failure state, avoiding infinite `Checking`.
- The failure state keeps the existing connect, retry or re-login entries, without changing Z.ai / BigModel family mode, provider id or entitlement rules.

## Impact Surface

- Desktop, Web and mobile remote share the UI hook; the timeout only affects the entitlement display state, not the provider registry, task realtime, stream or replayable/continuous semantics.
- Windows/macOS/Linux behave uniformly: when the underlying request does not settle within the timeout, all fall from `checking` to `unavailable`.

## Proactive Re-login After Personal Plan Credential Failure

For a Z.ai / BigModel personal Coding Plan's `credential-failed` state, the right-side action is "re-login", with the note "获取套餐失败，请重新登录后重试。" (Failed to fetch the plan, please re-login and retry.). The state is not interpreted as expired OAuth, and the account is not auto-signed-out. Other failures, not-logged-in, not-purchased and Start/Team states keep their original behavior. A logged-in Start plan fetch failure keeps offering "retry", reusing the Host manual refresh; a logged-out Start plan still goes through the login entry.

```text
Host Account State: credential-failed → settings page shows the failure notice
User clicks re-login → onLogin({ forceOAuth: true })
→ existing requestLoginEntry(current family) → unified OAuth login
→ oauth-login-entitlement → Host re-fetches credentials and publishes entitlement
```

Login state stays managed by the unified login flow; the UI adds no credential cache or state owner. Desktop and mobile share the component, with no change to continuous/replayable recovery boundaries. Cancel or failure follows the existing login flow and may be retried.

Acceptance: both vendors' personal plans show re-login and the failure notice; the click must pass forceOAuth (even already logged in on the same family, it must not degrade to a silent refresh); buttons are disabled while loading; other plans do not show this round's dedicated action. The component browser covers desktop/narrow, Chinese/English, dark/light themes; a component fixture does not equal full Electron/mobile-remote OAuth E2E.
