# Rewards center embedded integration

## Scope and ownership

On Windows/Linux, the Rewards page and its login entry must keep the top window buttons; closing the web page and closing the window are independent actions.
`marketing-touch-rewards.test.ts` opens Rewards and, after login, asserts the window controls are visible and not covered; macOS keeps the native traffic lights.

The Rewards center (Rewards) menu entry uses the Lucide `Gift` icon, keeps `size-4` and inherits the text color; the account avatar's `User` icon is unchanged.

The Rewards center entry shows only when the existing user login state is non-empty; when logged out or after sign-out the whole row is not rendered. Desktop and Web share the same condition, and no copy of the login state is added.

Marketing navigate with page=rewards shares the RewardsProvider. The web page accepts only /{cn|en}/rewards; the old page=referrals and the old /{cn|en}/referrals are both rejected. The Provider alone holds the attempt ID for login continuation: cancel/failure/replacement discards it, and on success with the user ready it opens only once, independent of the rebuild when the marketing instance switches accounts. See marketing-touch-actions.md.

The menu entry keeps 「邀请好友 [奖励] / Refer a friend [Rewards]」 (zh: Invite friends [Rewards]), and the embedded page title is 「奖励中心 / Rewards」 (zh: Rewards center). The entry text and the title use separate rewards i18n keys. The menu width fits both Chinese and English content, and light/dark themes and mobile support are kept. The real invite-friends, invite link and invite records inside the page still use referral/invite semantics.

The bottom-left avatar menu shows 「邀请好友 [奖励]」 (zh: Invite friends [Rewards]) below Upgrade. The window-level Rewards Provider alone holds the open state, does not depend on plan inventory, and does not change task, model or settings navigation. The App and website share the URL/bridge contract; invite data and rewards are owned by the server, and the page's current static sample does not count as business completion. Coding Plan purchase completion, channels and the theme protocol stay compatible.

## 2026-09-15 Rewards switch verification

- App: 88 related unit tests, full typecheck, lint and architecture check passed; the menu keeps invite friends and the rewards badge.
- macOS Electron: 3 E2E tests passed (marketing navigation/single report, menu/theme/language/close, cancel login). The exit cleanup of the final run desktop-e2e-20260915-094821-908 reported a process timeout, and that PID exited afterwards; passing functional assertions does not mean the exit phase had no anomaly.
- Website: 5 unit tests, production build, typecheck, lint of affected files, browser checks of the new zh/en paths returning 200 and the old home page returning 404, the real invite sub-routes, and 390/900/1440px light/dark layouts passed. Full Website lint still has existing errors in unrelated files, which were not changed.
- Not verified this time: production deployment, real server-side reward granting, Windows/Linux native runs; the task real-time path and the Coding Plan protocol are not changed.

## Address and mode

The entry shows the rewards badge, keeping the original plugin badge size, 6px text spacing and gift icon style.

The shared EmbeddedWebsiteHeader (invite friends and upgrade pages) has bottom padding 0, keeping top py-4 and left/right px-6 / max-sm:px-4.

Layout constraint: the App WebView fills the usable window width, with the page scrollbar at the right of the window; the website handles content width limiting and centering internally. The top navigation stays fixed outside the scroll viewport, and no outer App scroll container is added. This fix does not change the Coding Plan or the Web/mobile external open paths.

- Explicit local development integration: http://localhost:3000; test: https://zcode.z.ai; production: https://zcode.z.ai.
- `pnpm dev:desktop:test` uses the test domain by default; `pnpm dev:desktop` uses the production domain by default, and development mode does not switch to localhost automatically.
- Local Website integration is started explicitly: `VITE_REWARDS_WEBVIEW_ORIGIN=http://localhost:3000 pnpm dev:desktop:test`. It overrides only the rewards web address; the App API still uses the test environment; language, theme and auth protocols are unchanged.
- URL: /{cn|en}/rewards?embedded=app&theme={zai-light|zai-dark}; zh-CN maps to cn, en-US maps to en.
- Local addresses are allowed only for development/E2E; production and test deployments validate the HTTPS origin, exact path and embedded marker. User info, forged subdomains and look-alike paths are rejected.
- Desktop uses an isolated WebView; Web/mobile use an HTTPS external web page and website login, and never put the App token in the URL or pass it to the external browser. desktop-continuous / web-remote-replayable, host attachment and the authoritative task state are unchanged.

## State and timing

### Rewards page request headers (2026-09-16)

Final decision: visiting the Rewards page injects no App common request headers or Authorization. The earlier request-header scheme is revoked; the full common headers and Bearer JWT are used only for the App's own `/event/report`, see [Report delivery contract](monitoring/event-report-delivery-reliability.md).

```text
打开 WebView（普通网页请求） → dom-ready → 原 bridge 注入/状态同步（保留）
```

Remove the Rewards-specific request context IPC, hook, Main network interceptor and the matching schema; web page loading no longer waits for request headers to be prepared.

The bridge keeps login state, theme, language, the storage injection the current web page needs, and navigation/account generation checks. Web/mobile external opening still does not hand over the App token, and task continuous/replayable is unchanged.

Acceptance REW-17: the first request/refresh carries no extra App common parameters or Authorization; the original bridge/menu/theme/language and mobile external links are unchanged. The early request-header verification records at the end of the file are historical evidence of the revoked scheme only and do not represent the current protocol.

Final regression: local Electron `desktop-e2e-20260916-043702-139` passed 3/3, and the login/anonymous request headers of the App `/event/report` were confirmed; Docker was not used. After removing the dedicated IPC/hook, the "request header context preparation" prerequisite step no longer appears.

```mermaid
sequenceDiagram
  participant App
  participant Bridge
  participant Website
  App->>Website: 打开含语言路径和首屏 theme 的地址
  Website->>Bridge: 订阅后读取当前快照
  App->>App: dom-ready 后校验地址并读取当前账号凭据
  App->>Bridge: 确认导航/账号代次未变化，清旧凭据并注入新凭据与上下文
  Bridge->>Website: auth/theme/lang 通知
  App->>Bridge: 实际主题变化
  Bridge->>Website: 原地更新 data-theme，不重载
  App->>Bridge: 语言变化
  Bridge->>Website: 替换语言路由，保留 embedded/theme
```

## Bridge v1

### 2026-09-15 direct switch decision

- Change layers: presentation / validation / commit-effect / persistence; existing state ownership is unchanged.
- Page-level directories, components, functions, types, i18n, logs, test identifiers and build entries are all unified as Rewards/rewards; the local environment config is changed to VITE_REWARDS_WEBVIEW_ORIGIN, and the old variable is not read.
- The new partition is persist:zcode-rewards and the new context event is zcode-rewards-context; window.zcodeBridge and the OAuth/JWT keys are unchanged.
- The old persist:zcode-referrals partition is not migrated, not read and not cleaned up automatically; the old event is not subscribed, no old alias is exported, the old path is not supported, and no redirect or fallback to the old page on switch failure is added. The existing illegal-config validation, security rejection and the ordinary Web no-bridge behavior are not migration fallbacks and are kept.
- The Website's /invite, /invite/accept, /invite/unavailable and /referrals/unavailable are real invite business, not part of the removed Rewards home page, and keep their original semantics; only the old /{cn|en}/referrals root page returns 404.
- Upgrade, claim, marketing report, task/session, mobile replayable and desktop continuous are all unchanged. User data/rewards still belong to the server, page display state belongs to the Website, and login continuation belongs to the window Provider.

| Acceptance item | Setup/action | Assertion/evidence |
| --- | --- | --- |
| REW-13 | Build and validate URLs for three environments, cn/en, light/dark | Only the exact rewards path; old paths, look-alike paths and old config are rejected/not read, unit test |
| REW-14 | After installing the bridge, dispatch old and new events separately | The old event does not update state and the new event takes effect; the partition uses only the new name, unit test/desktop E2E |
| REW-15 | Open from the login menu and the marketing button | Gift + 邀请好友 [奖励] / Refer a friend [Rewards]; rewards routing, auth, language/theme and single report work, real Electron E2E |
| REW-16 | Website normal/embedded old and new home pages and invite pages | New page 200, old home page 404; invite routes unchanged, zh/en light/dark and 390/900/1440px, no horizontal overflow, browser test |

The above cases are accepted per the user's decision; migration/old-version compatibility combinations are pruned, and no migration tests are added. The original login/bridge isolation case IDs REF-01…12 are reused; the initially added E2E stays pending, see the 2026-09-16 promotion decision below, and Docker is not used. The graph keeps stable capability IDs and adds the Rewards alias and the marketing entry relation; codegraph is unavailable, so a two-layer static call check was used, and no full index scan is claimed.

window.zcodeBridge provides getTheme/onThemeChange, getLang/onLangChange, getAuthState/onAuthChange. Subscriptions return an unsubscribe function; reads return null when not yet ready. theme is zai-light/zai-dark and locale is zh-CN/en-US. AuthState is {status: ready|anonymous, provider: zai|bigmodel|null, revision: number}; ready only means injection is complete, not that server-side signature verification succeeded. Events carry no token. The purchase-completion capability is forbidden on the invite page.

The credential keys are the same as the purchase page: the current channel's oauth:zai:access_token or oauth:bigmodel:access_token, and sparkjwttoken. Old values are cleared on account switch and close; before each injection and after each async read, the current URL, component lifecycle and account generation are checked, so an old result cannot be written into a new page. No active invite submission or automatic business retry on auth failure is added.

## Impact surface (static check)

| Layer | Entry/shared implementation | Ownership/constraint |
| --- | --- | --- |
| must-inspect | WorkspaceSidebar avatar menu, Root | Rewards opening is independent of the Coding Plan inventory |
| must-inspect | Web shell, Rewards Provider | Reuses display controls; auth and callbacks are separate |
| must-inspect | desktop will-attach-webview, preload, partition cleanup | Trusted pages limit bridge permissions, not spread to ordinary browsers |
| should-inspect | CodingPlanEmbeddedWebviewDialog | Purchase navigation, close, refresh and callback keep their original behavior |
| invariant-only | Mobile remote control, task flow | Runtime, queue and workspace identity unchanged |
| evidence-only | UI unit tests, Electron WebView E2E, website unit tests | Assert setup, action and result; a static sample does not stand for server integration |

codegraph is unavailable, so the above is a static source check and not a full call-graph scan; the semantic graph has added the Rewards node, the reuse of purchase-shell display, and the remote-control boundary relation.

## Acceptance and handoff

| Case | Setup and action | Assertion |
| --- | --- | --- |
| REF-01 | Build URLs for cn/en, three environments, light/dark | Domain, exact path, embedded/theme are correct |
| REF-02 | Menu click, repeated open, close | Entry below Upgrade; independent container; original task unchanged |
| REF-03 | Bridge ready before/after, theme switch | Snapshot readable, notified once, no page reload, unsubscribe works |
| REF-04 | Language switch | Route replaced keeping theme/embedded, no token carried |
| REF-05 | Inject/switch account/close/late async | Old value cleared, only the current channel kept, old injection has no effect |
| REF-06 | Foreign domain, look-alike path, malicious URL | No bridge/no credential injection |
| REF-07 | Load failure, refresh, reopen | Recoverable and old events do not leak into the new page |
| REF-08 | Ordinary web page/mobile | No crash without a bridge; App token not handed over |
| REF-09 | Regress Coding Plan | Original purchase bridge and completion refresh unchanged |
| REF-10 | Scroll the invite page in light/dark themes | WebView left/right edges match the window; page scrolls, top navigation position unchanged |
| REF-11 | Banner / standalone dialog dispatches navigate rewards | Opens the existing invite page, each confirm reports only once, no claim triggered |
| REF-12 | After unauthenticated navigation: login attempt succeeds, is canceled, fails, is replaced | Continue only with the same ID and the user ready; after cancel/failure/replacement no jump from another login; Web external link opens only once |

2026-09-16 user confirmed promotion: the 3 Rewards E2E tests moved to `packages/desktop/test/e2e/ui-shell/marketing/marketing-touch-rewards.test.ts`, included in the default spec scan, without Docker. The standard promotion dry run does not support ui-shell, so the marketing domain's manual migration is kept. In the formal run, the runner starts an isolated web fixture before the build and configures a random loopback origin, not depending on manually starting localhost:3000; the fixture implements only the web-side bridge consumption protocol and long-page scrolling, and does not replace real Website business or visual acceptance. The earlier real Website integration evidence is kept; real server-side signature verification, deployment and reward granting are out of scope for this case.

Promotion verification: local macOS Electron `desktop-e2e-20260916-033102-475`, formal path, no MANUAL_REVIEW switch, no manual web address override, 3/3 passed, runner exit 0. Fixture HTTP unit tests 16/16, root typecheck, desktop typecheck:e2e, lint (47 warnings / 0 errors) and architecture check passed. No Docker admission was done and no remote CI was run; account races, security boundaries and environment selection covered by unit tests are not claimed as new E2E.

## 2026-09-15 verification record

- Marketing rewards navigation increment: 8 unit test files, 113 tests passed; 3 macOS Electron E2E tests passed, including one confirm each for Banner/standalone dialog, anonymous login guidance/cancel with the report carrying no Authorization, and the original embedded flow. Login-success continuation, user-ready timing, cancel/failure/replacement and Web single open are covered by Provider unit tests; no real OAuth authorization was performed. The E2E exit cleanup had one timeout warning, and the process had exited by the time of checking.

- macOS Electron embedding localhost:3000 for real: entry below Upgrade, OAuth/JWT injection with the other channel cleared, light/dark switch without reload, zh/en round trip, refresh and close-reopen passed; screenshots are in the local E2E artifacts.
- Existing Coding Plan BigModel and Z.ai purchase-completion notification, close and Provider refresh E2E (two tests) passed; no real payment was made.
- 85 unit tests for URL/bridge/window navigation/startup auth and Coding Plan, and 18 unit tests for desktop commands and partition cleanup passed; 3 website protocol unit tests and the production build passed.
- App typecheck, lint and architecture check passed; lint has existing repo warnings. The graph has 4 existing dangling edges, none added this time, and the new source seeds were validated; the codegraph runtime index is unavailable.
- Not verified: Windows/Linux real devices, mobile browser real devices, real invite API, real token-invalidation responses, production/test environment website deployment. The website currently only subscribes to the auth-ready state and does not claim the server has verified login or granted rewards.

## 2026-09-16 request header verification record

- 6 related unit test files, 22 tests passed: covering request scope, window identity isolation, redirect revocation, requests with no owning window, anonymous requests, discarding late results after account switch, refresh re-reading the JWT, and the existing bridge/navigation behavior.
- macOS Electron 3 E2E tests passed, run ID `desktop-e2e-20260916-024814-751`. The requests sent by the first load and refresh were observed, confirming the common parameters and an Authorization with no Bearer; theme, language, close-reopen, marketing navigation and anonymous cancel were regressed at the same time. The tests record only the presence of request headers and do not output credentials.
- Root `pnpm typecheck`, desktop `typecheck:e2e`, `pnpm lint` (47 warnings, 0 errors) and `pnpm architecture:check --changed` passed. The desktop module is not yet in the managed architecture contract, so this cannot be taken as a complete boundary proof.
- An extra HEAD comparison of the separate main/preload/renderer TypeScript configs: existing config/type diagnostics remain, and no new file, error-code and message combination appeared; this extra check does not claim a pass.
- Not verified this time: real server-side signature verification, production/test website deployment, Windows/Linux and mobile real devices. Web business APIs are outside the request-header injection scope of the current exact page route; the bridge behavior is unchanged.
