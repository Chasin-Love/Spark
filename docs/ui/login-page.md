# Login Page

## Confirmed recovery after credential container corruption

When the Host confirms `credentials.json` is invalid as whole JSON, UTF-8, or a top-level string record, the startup page offers a "恢复凭据存储" (Recover credential store) entry. A healthy store, a missing file, a single-ciphertext decryption error, permissions, and ordinary IO errors do not enter this flow. The notice clearly states that OAuth, manually entered API Keys, Bot, MCP, remote-control, and other credentials need to be configured again. Opening the entry does not modify the original file; cancelling the confirmation box still keeps the original bytes.

Confirmation submission is handled solely by `ICredentialService`: inside the original cross-process file lock, re-read and check the corruption fingerprint the user saw, confirm it is still corrupt, back up the original bytes and read back to verify integrity; when a deterministic backup already exists with different bytes, keep the old backup and create a separate independent one, continuing only after read-back verification; then advance the recovery generation and atomically write an empty store. Backup/generation/write failures must not delete the original. When the fingerprint changed or the store is already valid, reject the stale confirmation and re-check the state; repeated clicks must not clear an already-recovered or newly saved store again.

`credentials.json.recovery-generation` stores only the random recovery generation, never credentials. Ordinary reads take no write lock and check the generation before and after IO; writes read the generation when the request enters and check it again after taking the same file lock. After recovery advances the generation and before the empty store replaces it, the original is still the confirmed-corrupt content, and reads must strictly parse and reject it, never treating it as a valid login. All writes keep running inside the same file lock. Old requests fail and must neither return the old login state nor write old values into the new empty store. Normal concurrent saves keep the original in-lock merge semantics. The recovery generation is persisted before the empty-store replacement; when the replacement fails, the state can be re-checked and confirmed, but old requests are still void.

API Key login also captures the credential recovery generation at entry, and both the credential save and the final default-config commit keep using that generation; when a recovery happens while waiting for the config lock, the old login fails and the default config stays unchanged. `saveIfAbsent` and `deleteIfEquals`, like ordinary writes, capture the generation when the call enters and re-check after taking the credential lock; old conditional writes/deletes queued during a recovery must fail, and conditional operations initiated after the recovery keep the original compare-and-merge semantics. Cross-file commits keep following the single order config lock → credential lock.

An OAuth pending attempt keeps the credential generation from startup. All repository reads and writes on the network response, callback, and completion stay bound by this generation and cannot re-acquire write eligibility for the old login after another Host completed a recovery. Cache recovery, session validation, refresh, and logout also keep their request-start generations; nested operations use the outer generation.

After recovery completes, show the saved backup and a "重新加载" (Reload) button, reloading the same page to restore the original login flow; no automatic login, no automatic backup refill, no update installation triggered. The UI shares theme, i18n, and responsive components. This recovery entry is only allowed on local Desktop. Mobile's Credential RPC keeps only ordinary load/save/delete and rejects inspectStore/recoverStore; the UI shows no recovery entry or local backup path. Mobile/shared-host cannot establish a trusted workspace connection when credentials are unreadable; recover and re-login on the computer first, then connect the phone; do not bypass pairing auth to expose a reset entry, and do not build a separate mobile credential store or runtime.

```mermaid
sequenceDiagram
    participant UI as recovery page
    participant Store as credential service
    participant Lock as original credential file lock
    UI->>Store: check the container
    Store-->>UI: corruption fingerprint (no raw content)
    UI->>UI: show the impact and wait for user confirmation
    UI->>Store: confirm recovery (fingerprint)
    Store->>Lock: queue and re-check the file
    Store->>Store: back up original bytes, read-back verification
    Store->>Store: advance recovery generation, atomically write empty store
    Store-->>UI: success; old reads/writes and repeated confirmations void
```

At startup, if no OAuth user was restored and no usable model provider configuration exists, Root shows the `WelcomeScreen`.

All in-app login entries converge on `WelcomeScreen` and reuse `LoginPanel`'s OAuth and API Key flows, avoiding separate state machines for manual login, startup guidance, and model provider connection:

Login channel metadata and current account state handle errors separately. After `getProviders()` succeeds, even if `getActiveProvider()` rejects due to corrupt credential JSON, decryption, or storage read failure, keep the obtained channels, set the hook's current account projection to empty, and end loading; do not claim login success, write credentials, or rebuild the credential store on that basis. When the channel read itself fails, still clear the channels. Refreshes follow the latest request generation; late success, failure, and end events, and requests from an unmounted hook, must not overwrite the current UI state.

- Startup auto-guidance: `WelcomeScreen`, opened by the provider availability guard
- Manual login entry: `WelcomeScreen`, opened from the settings page or the workspace shell's login action
- Model provider connection: `loginEntryRequest` opens `WelcomeScreen` and automatically starts the given provider's OAuth
- Login content container: the page keeps the `ThemeHeroVisual` background; the login card uses `bg-background` + `shadow-md`, keeping rounded corners and dropping the border
- Login action area: the 「浏览器授权登录」 (Authorize login in browser) and 「使用 API key」 (Use API key) buttons are the same width as the login content (full width), stacked vertically; brand mark to title 16px, title to subtitle 4px, subtitle to action area 28px
- The login title uses `text-ui-xl`, following the unified UI font size.
- The card and the bottom agreement share one vertical layout; with ample space the card centers and the agreement sticks to the bottom, and with insufficient space the content area allows vertical scrolling, and the card, all form actions, and the agreement must not overlap or clip. The native drag region and desktop window controls always stay outside the scroll area.
- The page bottom centers the agreement row and the copyright row: the agreement row copy follows the UI language, the user agreement link opens `https://forge.z.ai/terms`, and the privacy policy link opens `https://forge.z.ai/privacy`, both handed to the system browser via `IPlatformService.openExternal()`

After the OAuth callback completes, the API Key is saved, or the user clicks "跳过" (Skip) at the bottom of the API Key form, the login page closes and returns to the normal Root route.

In the OAuth waiting state, after getting the authorization URL, show "浏览器没打开？复制登录链接" (Browser didn't open? Copy the login link) under the waiting notice. The copy button writes only this login attempt's `authorizeUrl` to the clipboard; on success it shows "复制成功，请到浏览器中粘贴并打开" (Copied; paste and open it in the browser), and on failure it prompts a retry. Cancelling, failing, succeeding, or restarting login clears the old URL; the link of an ended attempt must not be copyable. This entry reuses the standard clipboard API and does not change the OAuth callback, polling, or browser invocation flow.

When OAuth start, polling, or callback fails, the error copy is shown via a global toast; the login card keeps only the "重新登录 / 取消" (Log in again / Cancel) actions and no longer renders a warning bar, avoiding error copy occupying card layout.

When the user clicks "跳过" (Skip) or enters the empty-draft home page with no usable model from another entry, the home page must show the existing `modelConfigMissing` error banner, offering upgrade and model configuration entries. That banner only projects local provider readiness, and does not trigger Agent startup, deferred draft session creation, network probing, or warm-up failure retry; it clears automatically after a valid provider/model is saved and the draft model hydration completes.

When the empty draft also shows the workspace / Git context header, the error banner must be an independent surface above the input card shell, not embedded in the rounded card wrapping the context header and editor; a fixed `mb-6` (24px) gap is kept between the banner and the input card. The visual order is fixed as "error banner → dedicated gap → select workspace / Git branch → input box". Desktop and mobile Web use the same DOM order and container hierarchy; the responsive layout may only change wrapping and density, and must not move the error banner below the workspace entry or merge it back into the input card shell.

The API Key login form shows a `Get API Key` external-link entry on the right when the input is empty; once the user has entered or backfilled an API Key, the entry hides, avoiding the link occupying key-editing space. The link target follows the currently selected provider:

- Z.ai：`https://z.ai/manage-apikey/apikey-list`
- BigModel：`https://bigmodel.cn/apikey/platform`

On first entering the API Key login form, the provider default depends only on the App's currently resolved `locale`: Simplified Chinese (`zh-CN`) defaults to BigModel, English (`en-US`) defaults to Z.ai. `locale` already includes the resolved result of the "follow system" language preference, so the form no longer reads the system language or provider history separately. This rule only handles form initialization; after the user switches providers manually, a language broadcast must not override the current selection.

External links must open via `IPlatformService.openExternal()`, keeping desktop shell and Web `window.open` behavior consistent. The input keeps its password type and Enter-to-submit ability; the link button only jumps to get a key and does not take part in the save flow.

The API Key login form's cancel button has a "跳过" (Skip) link button at its bottom. Skipping only writes the `providerFamilyDomain`, `providerFamilyDomainUpdatedAt`, and `providerFamilyDomainMigrated` for the currently selected provider, used to confirm the Z.ai / BigModel run domain; it saves no API Key, fires no API Key login success event, and does not modify `modelProviderFamilyModes`. The run domain written by skipping is only a pre-login selection: when an account logged in later via OAuth cannot use that family, and that family has no saved connection selection (for example skipping with Z.ai chosen and then logging in via the China entry), login completion and startup recovery switch to a family the account can use; see the rule "当前账号用不了、且没有保存过连接选择的 `providerFamilyDomain`" (the account cannot use the current providerFamilyDomain and no connection selection was saved) in [login plan](../forge-login-rework.md).

After the startup auto-guidance completes, there is a direct path for new users: if no workspace is currently open, Root uses the conversation descriptor injected by Main, idempotently ensuring `<dataBaseDir>/.spark/workspace/default` exists via `fileService.ensureConversationWorkspace()` when needed. This workspace provides a real cwd, but the UI stays at "no project selected", letting the user chat directly without the project selection page. If the user skipped login and still has no usable model, that draft home page shows the `modelConfigMissing` banner per the rule above.

After manual login and model provider connection complete, only `WelcomeScreen` closes and the original UI returns; no default workspace is created.

Whole-store check and recovery only allow a local MessagePort attachment on local Desktop and cannot be called from any network RPC. When ServiceCollection publishes the credential channel, it rejects inspectStore/recoverStore by default; only when the Host explicitly gives a local-desktop recovery policy for local desktop are these two methods kept. Web Server, Source Server Core's `/ws`, `/ws/host`, compatible remote stdio, and mobile and remote/source-settings attachments all keep only ordinary load/save/delete; rejections return `feature_disabled`, returning no corruption fingerprint or backup path and changing neither the original file nor the recovery generation. An ordinary client acquiring host capability itself, forging a mode, or replaying a ticket cannot gain recovery permission. A connection's continuous/replayable mode still works per the original contract and cannot serve as authorization for whole-store recovery; this change adds no remote recovery feature or independent identity system.

| Publish entry                        | Connection / identity                     | Whole-store check and recovery | Existing ordinary read/write |
| ---------------------------------- | ----------------------------------------- | ---------------------------- | ------------ |
| Window Host MessagePort            | local Desktop + local scope               | explicitly allowed, still requires fingerprint confirmation and backup | kept         |
| Window Host attachment             | mobile, remote, source-settings, unknown scope | rejected                  | kept         |
| Web Server / Source Core           | ordinary `/ws`, including forged modes    | rejected                   | kept         |
| Web Server / Source Core           | `/ws/host`, including self-acquired valid tickets | rejected            | kept         |
| Compatible Server stdio / R3 proxy-stdio | SSH or other remote channels          | rejected                   | kept         |
| Other ServiceCollection publish entries | not explicitly granted the local recovery policy | rejected by default | kept         |

Ticket issuance, expiry, and one-time consumption follow the existing connection contract; this change does not treat a ticket as data-recovery authorization. Main fixedly injects the replayable mode for mobile attachments; the local recovery policy is not read from client RPC parameters. Source settings only proxy remote services and cannot regain remote recovery permission by borrowing the local process.

Pure attribution callbacks and full login submissions share the credential recovery generation captured by the pending flow. After a whole-store confirmed recovery, an old flow's attribution-only callback must reject and must not write `oauth:login_attribution` into the new empty store; the existing phase failure fallback is kept, and a new flow can still save attribution. This is late-write isolation, changing no attribution fields, login state, or network recovery permission.

## Login page layout regression

`auth-config/login/manual-review/pending/login-page-layout.test.ts` covers Zai Light / Zai Dark, Chinese / English, 1280x800 desktop, 390x680 narrow, and 640x400 short windows, entering the default login and expanded API Key states item by item. It asserts the card has no border and has a shadow, the title-to-action-area spacing is 28px, controls do not overflow horizontally, the card and agreement do not overlap, and the bottom agreement is visible after scrolling; screenshots are kept for manual acceptance. The narrow screen is a size simulation in the same renderer, not equivalent to a physical phone or Web acceptance. The new cases stay pending and are not auto-promoted.
