# OAuth Login Failure Copy and Failure-State Interaction

## Background

When OAuth login fails, the underlying service may return a specific error about the provider, network, token exchange or business account state. The login entry only needs to give the user clear, retryable feedback and should not show the raw underlying error on the login page.

## Rules

- The OAuth failure copy shown at the login entry is unified as: `登录失败，请重试` ("Login failed, please try again").
- Root-layer OAuth callback failures and login-entry-initiated OAuth failures both use the same shared copy.
- The specific error reason is written only to the UI logger, not into the `oauthError` store or the visible `error` state of `useOAuth`.

## Failure-State Interaction (from 2026-09-07)

- The failure-state UI is a three-piece set: warning Alert + "重新登录" (Re-login) (default, retrying the most recently failed channel) + "取消" (Cancel) (outline, same style as the waiting-state cancel).
- During failure, the channel button list is not rendered (render condition `status === "idle" && !oauthError`). Previously, a Root-layer `oauthError` failure reset local state back to idle, showing the failure block and channel buttons on the same screen with entangled state; the three failure entries (init failure / polling failure / deep link callback failure) are unified to one visual.
- "Cancel" aligns with waiting-state cancel semantics: it ends this failure flow and returns to the channel list without closing the login entry; switching channels goes "cancel → channel list", retrying the same channel goes "re-login". Previously the failure state only had "re-login" on the original channel, which made repeated failures easy and offered no channel-switch exit.
- Before starting a new login (`startTrackedLogin`), any leftover `oauthError` in the store is cleared, so the failure notice does not share the screen with the new flow's waiting state (such as closing the login entry after a failure, then auto-resuming login from the settings page).
- Retry, switching login method (API key) and other interactions are unchanged.

## Compatibility

- Desktop and Web share the `packages/ui` login entry, so the copy consolidation is done at the UI layer.
- The OAuth protocol, host process, relay and session/task realtime links are unchanged; desktop `continuous` and mobile remote `replayable` semantics are unaffected.
