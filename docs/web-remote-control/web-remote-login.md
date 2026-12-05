# Web Remote Login V2

`/remote/v4` (with trailing slash) is the only formal OAuth/QR entry of phone remote control. The phone uses only Relay V2; `/web-remote`, its callback and waiting pages, and the remoteControlToken/relayOrigin bootstrap are removed. The `/ws` and `/ws/remote/:id` of ordinary Web + Server are unchanged.

## Entry and Authentication

- `code` / `authCode` + `state` (or OAuth `error` + `state`) first renders the existing `WebCallbackPage`. Regional login (`zai` / `zai_cn`) takes the pending by the server-side `state`, hands the authorization code to the backend and polls the original flow; legacy BigModel login validates the nonce and exchanges the token. Both write to same-origin localStorage, then replace to the safe return address. Rules: see [Regional login same-page navigation](#regional-login-same-page-navigation).
- The OAuth callback address is based on `/remote/v4` of the build endpoint origin, and keeps the `app_version/sid/mid/name` parameters of the same-origin remote URL before login (including empty values and encoded device names). It does not copy unknown parameters, old credentials, historical code/authCode/state/error or the fragment; share login keeps its own callback address. Z.AI uses `redirect_uri`, BigModel uses `redirect`, and the authorization origin varies with the build environment.
- `WebAuthService` saves this login record (nonce, provider, full callback address) into same-origin localStorage through `BrowserOAuthCredentialRepo` when starting authorization, keyed by nonce. The callback takes out only the record matching the nonce in state, deletes it on read, then exchanges the token with that record's provider and address; when no record is found it reports a CSRF failure, does not request a token and does not touch other records. A token request address must not be assembled from a callback URL containing authorization parameters. Reasons and boundary: see [Callback landing in another tab of the same browser](#callback-landing-in-another-tab-of-the-same-browser).
- Without a JWT it shows the same two OAuth entries as desktop, Z.AI / BigModel (Z.AI first, with the same desktop icon, connection text and global/China labels), and prompts to use the same platform and account as on the computer. The login card header has the desktop title-bar app logo icon on the left (40px, decorative image) and the "Spark" brand text and title on the right; it no longer uses the letter placeholder in an accent-color square. The device list page and the QR placeholder page headers use the same logo at 20px plus the "Spark" text; see [device list spec](./relay-v2-pairing.md#列表排布与文本线框). After a choice, both buttons are disabled, and the selected provider is passed into the existing WebAuthService through the entry orchestration; the callback exchanges and saves credentials by the pending provider. No API Key entry is added, because remote control needs an account identity; the QR code carries no credentials and does not infer a login platform.
- Without a JWT it renders the login page; appReturnTo is the current full URL. The safe return keeps only same-origin `/remote/v4`, `/remote/__test__` (both with trailing slash) and the existing share paths, with a query whitelist of app_version/sid/mid/name.
- With a JWT and a SID it directly requests a terminal token and connects to V2; without a SID it reads devices of the current account, and connects directly if the latest SID is online; if the latest SID is offline but the same computer (latest MID) has exactly one online connection, it connects to that connection; otherwise it shows the device list (rules: see [landing](./relay-v2-pairing.md#落点状态归属与刷新)). Offline devices are not clickable; selecting an online device writes back sid/mid/name/app_version and connects, with manual and return-to-foreground refresh supported. The device page shows the current login account and platform under the title, and "switch" opens the switch-account confirmation dialog below.
- A token 401 clears the local session and returns to the login gate without confirmation; a manual user "switch account" needs confirmation first, then clears the session and keeps the current URL. AUTH_FAILED is not retried infinitely as a network error.

### Manual Switch-Account Confirmation

The "switch account" of the device list page and the `device-not-owned` failure page share a centered confirmation dialog. The title is "切换账号？", the body is "将退出当前手机网页端账号，返回登录页。电脑端仍保持登录。", and the actions are "取消" on the left and "退出并切换" on the right. In English they are "Switch account?", "You will sign out of this mobile web session and return to the sign-in page. Your computer will stay signed in.", "Cancel" / "Sign out & switch". The buttons use neutral primary/secondary styles, not danger red.

The dialog state is held only by the shared confirmation component Dialog, without duplicating auth state; the UI exposes the existing Dialog primitive through the `@spark/ui/dialog` subpath, the Web layer composes this feature's text and trigger button, and the confirm button reuses `WebRemoteControlEntry.switchAccount()`. The default focus is on Cancel, and focus is trapped in the dialog; clicking Cancel, the mask or pressing Esc closes it and focus returns to the entry button. Before confirmation it does not clear credentials, switch the entry view or cancel the list request; after confirmation it follows the original sign-out and URL-keeping logic. Automatic invalidation paths such as 401 or a missing JWT do not go through this dialog. The desktop continuous / phone replayable recovery boundary is unchanged.

```text
manual entry → Dialog opens (still logged in)
             ├─ Cancel / mask / Esc → original page (still logged in)
             └─ Sign out & switch → Entry.switchAccount → reset → auth.logout → login page
auth invalid ─────────────────→ Entry.switchAccount → reset → auth.logout → login page
```

Acceptance: both manual entries cover open, cancel, mask, Esc and confirm; cancel keeps credentials, the URL and the original page, and confirm clears the phone web credentials, returns to the login page and keeps the URL; a 401 shows no dialog. Browser verification covers 390px / 1024px, Zai Light / Zai Dark, and Chinese/English, checking focus restoration, Tab trapping, button reachability and no horizontal overflow. The regression lands in `webRemoteControlSwitchAccount.test.ts` and the pending `remote-login-v2.mjs` (MC01); controlled-browser evidence does not replace real-phone OAuth acceptance.

2026-09-22 local verification: 4 related unit-test files with 39 items pass, and 75 login-entry browser regression items pass; after the confirm helper split, 16 config groups re-ran independently and passed, and dialog screenshots without entry animation were re-captured. Screenshots and per-item results are in `.tmp/remote-login-v2-e2e/`. typecheck, lint (60 existing warnings / 0 errors), architecture, desktop E2E typecheck and the format check of modified code pass; Web/UI is not yet in managed architecture, and the boundary is checked by the component and entry regressions above. No real-phone, real OAuth or online deployment verification was performed.

## Storage and Boundary

`BrowserOAuthCredentialRepo` is the sole auth storage boundary, keeping sparkjwttoken, oauth:zai:access_token, oauth:zai:user_info, oauth:active_provider and the existing BigModel separate keys; in-progress login records use `oauth_pending_logins`. A fragmentary or expired session is treated as logged out after cleanup; clearing login credentials or signing out does not delete in-progress login records. The pre-orchestration reads the JWT through WebAuthService and does not copy the auth cache; the token is not persisted and does not enter QR, logs or business payloads.

## Dev Callback Forwarding

`VITE_DEV_ORIGIN=http://192.168.x.x:5173` writes the private-network `/remote/v4` into OAuth state.return_to and keeps the same group of remote parameters. A deployed callback forwards only with an explicit `VITE_WEB_REMOTE_ALLOW_DEV_RETURN_TO=true`; forwarding keeps the whitelisted parameters and appends this code/error/state, and nonce validation and token exchange ultimately run on the same origin that started the login. The existing share callback path stays supported. The Vite-only proxy forwards `/api/v1/oauth/token` and `/api/v1/remote` to the current build endpoint, ahead of the ordinary `/api` proxy.

For the full sequence, error mapping, copy table and acceptance matrix, see [Relay V2 phone first entry and recovery](./relay-v2-pairing.md#手机首次进入与恢复05).

Local `pnpm dev:web-remote-control` keeps the Vite root base, and the desktop default QR address is synced to `http://localhost:5173/remote/v4`; when debugging on a phone, point `SPARK_WEB_REMOTE_CONTROL_URL` at the reachable same path and configure the matching `VITE_DEV_ORIGIN`. Avoid using a `/remote` alias that is not in the OAuth return whitelist and losing the SID.

### Login Return of the Standalone Test Entry

The kept `/remote/__test__` test resource chain uses the same login gate. It is an allowed login source and return path, while the OAuth callback stays `/remote/v4`; the private-network callback whitelist is not widened. When starting authorization it keeps the test link's app_version/sid/mid/name, and after the callback succeeds it restores the original test path and parameters. Re-login after a 401 session cleanup follows the same rules.

```text
before: __test__ QR → login → source rejected, callback without parameters → safeReturn=null → /remote/v4
after: __test__ QR → /remote/v4 callback with the QR parameters
                     → original credential owner validates nonce, exchanges token → original __test__ link → V2 pairing
```

Acceptance reuses ML04: `/remote/v4` and `/remote/__test__` × Z.AI/BigModel × 390px/1024px × first login/401 re-login, asserting the actual authorization callback keeps the parameters, the token request uses the original redirect_uri, and it returns to the original entry and completes pairing. Unit tests also cover the test-entry trailing slash, rejection of external domains and unknown paths, sensitive query/fragment stripping, and the callback whitelist not widening. Desktop continuous, phone replayable and business owner are unchanged.

Test resource deployment still requires the same-origin `/remote/v4` callback page to include that return-path rule, with the gateway loading the matching version. A controlled browser regression does not replace the real OAuth whitelist, gateway or test image integration.

2026-09-20 local verification: the 6 new regressions failed before the fix, and after the fix codec, WebAuthService and entry orchestration, 3 files with 50 items, pass; the pending browser regression passes 59 items, including the 16 ML04 login path groups above, with results and 32 entry screenshots in `.tmp/remote-login-v2-e2e/`. typecheck, desktop E2E typecheck, lint (61 warnings / 0 errors), architecture and the format check of modified code pass. Tests use the existing dependencies (Vitest 4.1.4, lock 4.1.7); locked dependencies were not reinstalled, and no real OAuth, real device or deployment integration was performed.

## Dual-Platform Login Regression

```text
before: login page single button → entry passed no provider → WebAuthService defaults to zai
after: login page picks zai / bigmodel → entry passes provider + original QR URL
        → WebAuthService / BrowserOAuthCredentialRepo save nonce, pending provider
        → authorize with that platform → original owner validates callback and stores credentials → original QR URL → Relay checks account ownership
```

Credential owner, storage keys and nonce validation are unchanged; the connection, recovery and business owner of desktop continuous / phone replayable are unchanged. An existing Web login state stays usable, and switching account and 401 return to the same dual-platform gate.

Acceptance reuses `packages/web/test/e2e/remote-control/authentication/manual-review/pending/remote-login-v2.mjs`:

- 390px / 1024px × Zai Light / Zai Dark × Chinese/English show the two entries, with order, platform names and labels consistent with desktop.
- Each platform separately verifies click, authorization parameters, pending provider, token request provider, independent credential keys, return to the original QR address and terminal pairing; BigModel uses the authCode callback.
- After an account-ownership failure switch to BigModel, and after a 401 re-select a platform, keeping the original device URL.
- Build config tests cover the BigModel authorization domain of test / production; real third-party authorization and real-device QR are integrated separately, and local controlled responses do not mean online acceptance is done.

## Callback Keeping QR Parameters

```text
before: versioned QR URL → WebAuthService → fixed callback /remote/v4 → gateway loads latest
after: versioned QR URL → WebAuthService → callback with app_version/sid/mid/name
                       └→ BrowserOAuthCredentialRepo saves this address
       → gateway loads page by app_version → original owner validates nonce → exchanges token with the saved address
       → clear pending address → replace to safe app_return_to → original V2 pairing chain
```

Reuse the ML04 browser cases: both platforms × phone/wide screen take the callback address from the actual authorization URL, assert the QR parameters are fully kept, navigate after the authorization parameters are appended, and check that the token request redirect_uri matches the one at authorization. Unit tests add Unicode/empty values, unknown and historical authorization parameter stripping, cross-page recovery, nonce failure, legacy pending session compatibility and private-network forwarding. This change involves only Web OAuth; desktop login, continuous/replayable and business owner are unchanged. After release, real devices must verify both platforms allow and keep a callback address with a query; an entry missing app_version still depends on latest, so it cannot be claimed that online old resources are fixed.

## Callback Landing in Another Tab of the Same Browser

Some phone browsers, after the OAuth round trip, land the callback page not in the tab that started the login, or the tab is reclaimed by the system and rebuilt (for example after switching to the SMS app to read a login message). The login record previously lived only in the sessionStorage of the starting tab, so the callback page could not read it and reported "OAuth CSRF detection failed" before exchanging the token; clicking "log in again" still failed in the same environment, and only another browser could complete it.

```text
before: Tab A writes sessionStorage[A].nonce=N → provider login → callback lands in Tab B / the rebuilt Tab A
        → sessionStorage empty → null≠N → CSRF failure (no token request)
after: Tab A writes localStorage.oauth_pending_logins += {N, provider, redirectUri}
        → provider login → callback lands in any same-origin tab → take and delete the record of N → exchange token → safe return
```

- Records are keyed by nonce, and simultaneous logins from multiple tabs do not overwrite each other; at most the latest 5 are kept, so abandoned logins do not accumulate without bound.
- The nonce stays random, same-origin visible and single-use. When the nonce in state has no record it is rejected and other records are kept.
- A callback landing in another browser app is still rejected: that browser has no record of this login, which is the intended result of CSRF validation.
- It no longer reads the old version's `oauth_pending_nonce` / `oauth_pending_provider` / `oauth_pending_redirect_uri` written in sessionStorage. The gateway loads the same version directory for the starting page and the callback page by `app_version`, so only an in-progress login is affected when a deployment switches, and the user logs in again.

Acceptance: `browserOAuthCredentialRepo.test.ts` covers cross-tab retrieval, taking only the matching nonce, delete-on-read, the count cap and corrupted records; `webAuthService.test.ts` covers both platforms completing login on a callback page with empty sessionStorage, not requesting a token and keeping records on a nonce mismatch, and two tabs logging in in parallel each completing. The browser regression `remote-login-v2.mjs` ML07 completes the callback in a new tab of the same browser context, asserting the token request parameters, the return and the terminal pairing. Controlled-browser evidence does not replace real-phone-browser acceptance.

## Regional Login Same-Page Navigation

Regional login in 3.18.0–3.18.2 used `window.open` to open the authorization in a new tab with the original page polling. In the app's built-in browser `window.open` returns `null`, replaces the current page, or the original page pauses in the background, and the login fails. 3.17.2 used same-page navigation and did not have this problem.

```text
before: login page → window.open(about:blank) → init → popup navigates to authorization site (redirect_uri=server callback)
        → original page polls → user manually switches back to the original page → submit
        ✗ popup is null / original page replaced / original page paused in background
after: login page → init → localStorage pending += {flow, poll credentials, state, return address, deadline}
        → current page navigates to the authorization site (redirect_uri=/remote/v4?app_version&sid&mid&name)
        → callback page takes pending by state → GET /api/v1/oauth/cli/callback/{provider}
        → poll the original flow → ready → submit under the lock → replace to the return address
```

- It depends only on page navigation and same-origin localStorage, not on a popup or the original page staying alive. A callback landing in another same-origin tab completes the same way.
- Only `redirect_uri` is rewritten; the authorization site, `client_id` and `state` are unchanged. The authorization code is redeemed by the backend.
- The login page stays waiting after the navigation. It can be canceled before the navigation; cancel or failure clears this attempt and the pending.
- Session submission, Web Locks, sign-out and cross-tab invalidation rules are unchanged. For the full design and production verification evidence, see [same-page authorization](../zcode-login-rework.md#同页授权2026-11-16).
- Production share pages are served by the separate entry `packages/web-share` (`/cn/share/*`, `/share/*`) and follow the same rules as the full Web entry:
  - The login entry passes the cancel signal to `WebAuthService.startLogin` and returns its promise, so a cancel before navigation takes effect and a failure can be shown.
  - Before rendering, the callback page uses `WebAuthService.resolveCallbackReturnTo` to decide the "log in again" address. Regional login state comes from the server and carries no return address, so it can only be read from pending.

Acceptance: the remote/share × CN/Global × 390/1024 × dark/light combinations in `regional-login.mjs` assert the current page navigates to the authorization site, `redirect_uri` is the Web callback address and keeps the QR parameters, and no new page is opened; after the synthetic authorization site returns with `code/state`, it asserts the backend callback receives the original code/state, the session is written, and it returns to the original address. Boundary scenarios cover login still working when `window.open` is unavailable, cancel before navigation, a cross-tab new session replacing, legacy BigModel callback, unknown state, expired pending and clock skew. The share scenarios `share-cancel` (cancel before navigation) and `share-retry` (after an authorization failure "log in again" returns to the original share page) run in both entries; with `REGIONAL_ENTRY=web-share` set, only the share combinations and these two scenarios run, and `REMOTE_LOGIN_E2E_ORIGIN` points at the `web-share` dev server.
