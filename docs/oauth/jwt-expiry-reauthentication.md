# Spark JWT expiry re-authentication

## Status

- This document defines the desktop and Web clients' auth-recovery semantics after `forgejwttoken` expires.
- The signature and final validity of `forgejwttoken` remain the server's responsibility; the client only parses the JWT `exp`, to avoid restoring a clearly expired local session.

## Problem

The old implementation restored the logged-in display state from the cached `user_info`, checking only whether `forgejwttoken` exists, never the JWT `exp`. So after the JWT expired, the UI still showed logged-in, while balance, model, and other business requests kept carrying the expired credentials and failing.

The old `useTokenRefresh` only exposed a callback and never actually listened for 401; meanwhile Z.AI / BigModel currently has no client refresh implementation that can renew `forgejwttoken`, so a confirmed expiry must re-login.

## Product semantics

Cached session recovery returns three structured states:

- `authenticated`: the cached user is complete and the JWT is not judged expired by the client.
- `signed-out`: no complete cached session; no expiry notice is shown.
- `reauthentication-required`: the JWT has a valid `exp` and is expired at the current time (clock skew included).

When the JWT cannot be parsed or lacks `exp`, the client cannot prove it expired and keeps treating it as a compatible cache; the server can still reject it on later requests. A unified invalidation broadcast for server 401/403 is separate follow-up work and is not spread to all providers by string matching in this fix.

## State and timing

```text
Persisted OAuth session
        |
        v
Read user_info + sparkjwttoken
        |
        +-- session incomplete ----------------------> signed-out
        |
        +-- JWT has no usable exp / not yet expired --------> authenticated
        |
        +-- JWT exp already expired
                |
                v
        re-verify within the mutation queue that the provider, user_info,
        sparkjwttoken, and session generation still match the read snapshot
                |
                +-- snapshot changed (new login / provider switch)
                |       |
                |       v
                |   abandon the old cleanup and re-read the current session
                |
                +-- snapshot still consistent
                |       |
                |       v
        atomically clear the active provider, OAuth token,
        sparkjwttoken, and cached user_info
                |
                v
        best-effort clear the derived Coding / Start Plan providers
        (failures only log warn; never restore the old login state)
                |
                v
        reauthentication-required
                |
                v
        UI shows 登录已过期，请重新登录 (login expired, please log in again)
                |
                v
        the user clicks 重新登录 (log in again) -> the Welcome login page
```

## Interaction constraints

- An auth expiry is not a user-initiated sign-out, so no 确认断开连接 (confirm disconnect) or running-session second confirmation is shown.
- Clearing the auth facts happens before the notice box shows; the notice box must not become a blocking point for continuing to use the old JWT.
- After the user clicks 重新登录 (log in again), open the existing Welcome login entry directly, triggering no active sign-out telemetry or App relaunch.
- The provider startup gate may only close a `startup-provider-required` it opened itself; it must not overwrite the `session-expired` written by the JWT-expiry flow with `open=false`.
- One startup recovery shows the expiry notice at most once.
- The desktop Root uses a unified AlertDialog supporting Chinese/English and light/dark themes; the Web login entry clears the expired localStorage and goes straight back to the login page, never restoring a fake logged-in state.

## Process and multi-client boundary

- The Local Host OAuth service is the authoritative owner of the desktop local OAuth credentials; the renderer only consumes the structured recovery result.
- Web login uses browser localStorage but reuses the same JWT `exp` judgment semantics.
- A remote workspace creates no separate auth state; expiry handling does not modify task/session, relay, stream, snapshot, or owner state.
- This change does not touch the `desktop-continuous` or `web-remote-replayable` message links.

## Verification requirements

- An expired JWT must not restore the cached user, and the OAuth session credentials are cleared.
- An unexpired JWT keeps restoring the cached user, with no remote userinfo request at startup.
- Historical/test tokens without `exp` stay compatible.
- When derived-provider cleanup fails, still return `reauthentication-required`.
- When expiry recovery races a new OAuth callback, the credentials of the new login or newly switched provider must not be cleared.
- An expired JWT in Web localStorage is cleared and the user is not restored.
- The UI shows the notice once for `reauthentication-required`, and confirming enters the login page.
