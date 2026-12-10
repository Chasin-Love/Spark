# Settings page model provider two-column layout

`ModelProviderSection` uses a two-column structure of left navigation + right detail, and the right-hand page of the settings page scrolls vertically as one.

## Content height and scroll ownership

- CR-01: with a long navigation or long detail, the save/connectivity feedback must stay inside the visible area of the outer main and the detail column, and must not be positioned at the natural content bottom and vanish off screen. The feedback keeps the existing state and auto-close timing, and is positioned only by CSS sticky as an overlay that takes no layout space; the ancestor uses overflow-clip to keep the rounded-corner clipping, and no extra scroll container is created.
- After the real save feedback appears, MP-UI-06 stretches the left and right columns separately and scrolls to the top, middle and bottom, verifying that the feedback is fully visible at 1280×600 and 600×500 and does not change the content height.

CR-01 fix boundary: based on the Reviewer's 5cad9f6028 snapshot, only the SectionLayout clipping and the ProviderDetailFeedback positioning are adjusted, plus the matching spec/unit tests/E2E. The original snapshot contained extra CLI/signing nodes, which are not in the scope of this layout change. The old code measured visible=false in MP-UI-06; after the fix MP-UI-01/06 pass 2/2 (desktop-e2e-20260911-130920-521), layout unit tests 3/3, and typecheck and lint pass.

- The two-column CSS Grid has a minimum height of 36rem (576px by default), is stretched naturally by the content of the taller column, and the other column stretches to equal height.
- Navigation and detail drop their independent scrolling and edge scroll shadows; the title, description, action buttons and the whole model settings container scroll together with the outer main. The left settings navigation still scrolls independently.
- Keep the 224px / below-md 56px navigation breakpoints, the detail padding and the bottom feedback spacing; inner text boxes and independent dialogs can still scroll.
- Height is handled by CSS, with no JS measurement, state or persistence added; provider selection, editing, service calls and the desktop continuous / phone replayable boundary are unchanged.
- MP-UI-01 uses a temporary content-height probe to verify wide and narrow windows, either column being taller, equal height, and a real wheel driving the outer page; after the probe is removed the original provider operations continue.

Verification record (2026-09-11): layout unit tests 3/3, macOS Electron MP-UI-01 (1280px / 600px) pass; full typecheck, E2E typecheck, lint (0 errors) and architecture checks pass. The narrow-window verification covers the responsive CSS, and does not replace verification on a real phone or on Windows / Linux.

## Layout structure

- Outer container: `Card` semantic border, using `lg:grid-cols-[224px_minmax(0,1fr)]` inside.
- Left: the provider navigation bar, shown in two levels.
  - Level 1 (not clickable): `预制模型供应商` (preset model providers), `自定义供应商` (custom providers).
  - Level 2 (clickable): the concrete provider names.
- Right: the detail area of the currently selected provider.
  - Preset/custom: shows the endpoint, API Key (masked), model list and Claude slot mapping.
  - After selecting `添加供应商` (Add provider), the right side enters the add form.

## 2026-07-02 Provider family and connection mode layering

- The left navigation only selects a provider family or a custom provider. Z.ai / BigModel each take one entry on the left, which does not change with the number of Start Plans, personal Coding Plans or team Coding Plans.
- Start Plan, personal Coding Plan, team Coding Plan and API Key are connection modes under the same provider family, and are switched only in the "Connection mode" (连接方式) menu at the top of the right detail.
- There can be several team Coding Plans, all shown as items of the "Connection mode" (连接方式) menu, and no multiple left navigation nodes are generated.
- `selectedNodeKey` only represents the left navigation node; the current right detail item is derived from the connection mode settings of the family matching `selectedNodeKey` and the saved connection mode key.
- The WelcomeScreen initial selection first selects the matching family, then selects the right connection mode by entry intent.

## 2026-08-15 Team Plan API Key unavailable hint

- The availability of a Team Plan connection item is decided by the prewarm result of the team project API Key returned by the enterprise plan.
- When the team project API Key prewarm fails and the server returns `apiKeyUnavailableMessage`, the right status card should show that server copy first, for example `您当前暂无有效的团队套餐授权记录，无法创建API Key` (You currently have no valid team plan authorization record, so an API Key cannot be created).
- With no server copy, it keeps falling back to the local fixed copy `团队套餐未分配，请联系团队管理员。` (Team plan not assigned, please contact the team administrator.).
- This copy only affects the unavailability note of the status card, and does not change the Team Plan connection key, provider family, usage query or runtime key projection semantics.

## 2026-09-17 Sources of personal and team entitlement

- The personal Coding Plan requests `GET /api/biz/subscription/list` with the personal API Key, and judges an entitlement only when a Coding subscription is identified and both `status=VALID` and `inCurrentPeriod=true` hold. A missing Key, missing fields in the adopted Coding entry, or a failed request stays unknown; a successful empty array means no entitlement. The subscription list is parsed per entry, and unrelated or unrecognizable entries do not shadow a valid Coding Plan; a valid entry confirms the entitlement. With no valid entry and a suspected corrupt Coding entry it stays unknown, and otherwise it means no entitlement.
- The team entry comes from the organization/project membership of `GET /api/biz/customer/getCustomerInfo`, and the entitlement cannot be inferred from the existence of a project, active, or a client-side fill of pricing.
- The team requests `GET /api/biz/team/subscribe/product/querySubscribeDetail` with the business access token carrying `bigmodel-organization` and `bigmodel-project`. An entitlement exists only when `hasSubscription=true`, `status=EFFECTIVE` and `memberGrantStatus=VALID` all hold; `hasSubscription=false`, `EXPIRED` or `EFFECTIVE + UNASSIGNED` means no entitlement, keeping the not-activated, expired or unassigned semantics respectively; other unverified statuses and missing fields stay unknown.
- The valid BigModel response above was verified with a production account on 2026-09-17. Z.ai keeps the family domain and Bearer authentication isolated, and unsupported endpoints or unrecognized responses stay unknown, and cannot fall back to guessing the entitlement from quota.
- `includeSubscription` is kept as a compatibility parameter, but the Coding Plan snapshot always queries and returns the subscription summary, and a lightweight entry also cannot judge the entitlement from quota alone.
- The personal and team `quota/limit` (including `type=2`) only handle quota/usage display. Zero quota, missing data, a business failure or a transport error can neither create nor revoke a subscription. The usage snapshot must not build a subscription from the quota level, and must not attach a personal subscription to a team.
- Entitlement, call credential readiness and usage availability are three independent facts; the team query does not need to create/copy an API Key. A missing personal Key cannot be treated as no entitlement, and a failure to get the team call Key does not revoke a confirmed entitlement.
- The entitlement owner keeps the existing Account connection service and request identity check, and adds no cache; the existing usage cache upgrades its namespace and ignores old subscriptions synthesized from quota. Personal and team are queried independently, and a quota or refresh failure does not switch the current connection.

```text
账号身份 -> 个人 API Key -> subscription/list -> 个人权益
账号身份 + org/project -> 业务 token -> querySubscribeDetail -> 团队权益
选中身份 -> 调用 Key -> quota -> 仅用量展示
桌面 / 手机 -> 同一 Host 服务结果；原 continuous/replayable 边界不变
```

Acceptance: personal valid/not-current-period/empty list/missing Key/error; team valid/not subscribed/unknown status/missing fields/error; isolation of multiple organization projects; both kinds of quota being zero, having no data or throwing do not affect a confirmed entitlement; a team subscription does not inherit personal products or renewal dates.

## State model

- `selectedNodeKey`: the level 2 node currently selected on the left.
- `editingId`: whether the right side is in the editing state.
- `isAdding`: whether the right side is in the "Add provider" (新增供应商) form state.

State sync rules:

- When entering the add state, the `custom:add` node is force selected.
- When entering the editing state, the left selection syncs automatically to that provider node.
- When the currently selected node becomes invalid (for example after deletion), it falls back automatically to the first selectable node.

## Interaction constraints

- Level 1 titles are only grouping labels and do not respond to clicks.
- Clicking any level 2 provider node shows only that node's detail on the right.
- `添加供应商` (Add provider) is a level 2 node of the custom group, and like other nodes it drives the right content by selection.
- The refresh, save and delete paths are kept; the official codex/claude/gemini OAuth is no longer an entry of model provider settings.

## 2026-06-13 Left navigation narrow-window response

- In a narrow window, the left navigation of the model provider settings page shrinks from `224px` to a `56px` icon bar, and the right detail area keeps `minmax(0, 1fr)`, so the left column does not squeeze the main form content.
- The response order is: the outer Settings sidebar collapses first at `lg`, the model provider navigation then collapses at `md`, and the Plan/Usage cards finally go vertical at `sm`.
- The compact state shows only the provider icon, loading state and status dot, and entries stay square icon buttons; provider names, connection mode badges and group titles are hidden at the visual layer.
- All clickable navigation items keep using the wrapped `ControlHintTooltip`, which shows the provider name on the right on hover/focus, so the current entry can still be recognized in the collapsed state.
- Drag sorting stays at the icon position of custom provider entries, and does not change the existing provider id sort semantics.

## 2026-06-13 Plan Card narrow-window response

- Below `sm`, the right-hand Coding Plan / Start Plan cards may switch from a horizontal to a vertical layout, so the main info, status and action buttons no longer squeeze each other.
- The usage summary cards of an activated plan stay side by side horizontally on wide screens; below `sm` they stack vertically, keeping each card's title, model description, percentage and progress bar.
- The price info and purchase button of a plan purchase card are arranged top to bottom below `sm`, and the button width follows the container, so long copy or localized text cannot break the card.

## 2026-04-07 Left navigation style alignment (reference: z-work)

- The left column width narrows from `280px` to `224px`, and the group/entry spacing is unified, reducing visual noise.
- The group title changes to the inline title style of `text-ui-base + font-semibold`.
- Nodes change to a "border selected state" instead of a pure background selected state:
  - Selected: `border-primary + text-foreground`
  - Unselected: `border-transparent + hover:border-border-hover/60`
- A provider icon is added on the left of a node:
  - Preset providers: use the OAuth provider logo (`Z.AI` / `BigModel`)
  - Custom providers: use the generic `Package` icon
  - Add provider: keeps the `Plus` icon and uses `text-primary` to strengthen discoverability
- The status dot on the right of a node changes to `CircleIcon`, and distinguishes blue (`text-sky-500`) from gray (`text-gray-400`) by whether it is available.

## 2026-04-07 Right detail area style alignment (reference: z-work)

- Detail cards are unified as a panel style of `rounded-2xl + border + bg-background/50`.
- The title weight stays `font-semibold`, and the size narrows from the rather large `text-lg` to `text-ui-lg`.
- Field labels are unified as `text-ui-base font-medium text-foreground-subtle`, weakening visual noise.
- Inputs and read-only displays are unified as `rounded-lg + bg-input`, visually consistent with other settings forms.
- The model list "Add model" (新增模型) button changes to the secondary button style (`secondary`), with the hover background filled in.
- The body description font of placeholder cards is unified to `text-ui-base text-foreground-subtle`.

Personal and team subscription responses keep the existing envelope contract: `code` may be omitted, and when present only `0` / `200` is accepted; `success=false` is always rejected. The data part is still validated by each subscription schema.

The checking state and error state of the plan status row are mutually exclusive: while `checking`, only a spinner and the "checking" copy are shown, without overlaying the previous round's team error icon, orange color or server error message; after the query completes, the hint is restored by the final state. The login button keeps using the separate actionStatus/loginLoading.

In team detail, an ordinary entitlement query failure or a Project Key fetch failure does not mean OAuth is invalid, and should show retry rather than connect account. The retry order is to refresh the Host account/credential, then force-refresh the entitlement of the current organization and project; an explicit unassigned plan keeps showing the administrator hint, and only an explicit not-signed-in or expired login enters the login flow.

When the team subscription is explicitly `status=EXPIRED`, the entitlement is unavailable and the expired reason is kept; `EFFECTIVE + UNASSIGNED` is unassigned. Unknown enums and request failures stay unknown, and cannot be inferred as not activated. The shared entitlement snapshot carries an optional teamPlanUnavailableReason under `no_plan`; the UI shows an expired/unassigned hint, and does not show connect, fetch failed or retry. An explicit subscription expiry takes precedence over an old Project Key error.

`团队订阅响应 → 服务解析明确原因 → UsageEntitlementSnapshot → 当前团队状态行` (team subscription response, service parses the explicit reason, UsageEntitlementSnapshot, current team status row); the existing service and snapshot remain the only state source, and the desktop/phone recovery boundary is not changed.

The team read-only subscription query always uses the family, organization and project identity of the selected navigation item, and is not affected by the execution Provider availability gate; when the identity is missing, no team request is built.

When personal and team have an explicit no entitlement, the model list in the detail (including add, edit, test and switches) is hidden, while the model settings page entry, the plan status card and the existing banner are kept, and no saved config is deleted. Personal `notPurchased` and team `not-allocated` / `expired` count as explicit no entitlement; while querying, a query failure or a Key fetch failure cannot be inferred as no entitlement, and the existing model config display is kept. The plan card and existing banner rules are unchanged. Acceptance covers entitled, no entitlement, failure and querying, and the no-entitlement state without an Effective Provider.

The Start Plan detail does not show the trial plan promotion banner (including the not-signed-in and no-entitlement states), and keeps the top plan status card and the existing personal plan banner; when personal/team is not connected the trial plan promotion banner is likewise not shown and the model list is hidden; the connection status card and the personal/team plan banners are kept, and no config is deleted.

When BigModel is signed in but the personal plan is not activated, the purchase area shows both the personal and team plan banners from the static catalog. A team historical subscription mark does not hide the team purchase entry; prices still come from the static catalog products, and no product or price is forged.

Start Plan validity fallback: the shared balance read takes the HTTP Date as this response's time, uses a valid JSON server_time when it is missing, and only then the local time; an active plan that has reached ends_at is normalized to expired, and balance buckets belonging only to expired plans are removed. Entitlement checks and usage snapshots consume the same result. With no valid plan and an expired plan present, the snapshot carries startPlanExpired, and the UI shows "Trial plan expired" (体验套餐已过期), hides the balance and model list, and keeps the existing upgrade/purchase entries. A valid plan among several plans is still shown; a missing/invalid end time is not presumed expired.

The purchase banner of the Start Plan detail must also check the valid personal/team entitlements of the same account platform: when a personal or team connection with status=purchased exists, the personal and team purchase banners are hidden, and the Start expired state is still shown. Historical subscribed, expired, unassigned, query failure and other-platform entitlements cannot trigger hiding; the purchase rules of the personal/team details themselves are unchanged.

When a valid personal or team plan already exists on the same platform, the "Upgrade · 150% quota" (升级 · 150% 配额) button of the Start Plan card and its campaign note are hidden together, reusing the valid-entitlement check of the purchase banner. The balance and model list of valid/pending Start multi-cards keep their original display; the upgrade actions of the personal/team details themselves are unchanged.

The left Zhipu navigation of the settings page restores brand naming: BigModel / Z.ai, and the separate trial entry shows Start Plan; both the Chinese and English UI keep these names. Icons, status dots, navigation keys, connection modes and the right-hand provider brand title are unchanged.

The settings page matching identity of a team connection is platform, organization and project. When the saved product ID differs from the current product ID of the subscription endpoint, the same organization/project stays selected; neither the initialized entitlement snapshot nor the later product list may show "Connection unavailable" (连接不可用) or an empty option because of it. The product ID keeps serving as plan metadata, and the display matching does not write back to the selection or change request authentication or execution eligibility; different platforms, organizations and projects stay isolated.
