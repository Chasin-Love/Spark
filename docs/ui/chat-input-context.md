# Chat Input Context

> **Current status**: this doc is calibrated to the V4 composer wiring. Context usage comes from the V4 conversation snapshot,
> and no longer reads the legacy task runtime/store.

## Goal

Change the context usage at the bottom of the chat input bar from static text to the AI Elements `Context` compound component.

## Current implementation

- `packages/ui/src/v4/composer/V4ComposerToolbar.tsx`
  - Convert the snapshot's `usage.contextWindow.usedTokens` / `maxTokens` / cache / breakdown into the input-bar display model
  - Reuse `ChatContextUsage` from `packages/ui/src/chat-input-toolbar/contextUsage.tsx`
  - Reuse the already loaded Z.ai / BigModel Coding Plan entitlement, without issuing duplicate quota requests in the context menu
  - Coding Plan `Usage Remaining` reuses the paid Coding Plan entitlement/state parsing utilities, but its display entry stays only in the input-box context and the Usage page
  - The footer badge and the input-box context Coding Plan entitlements use the same provider/apiKey fingerprint cache and align the paid plan query params, avoiding splitting same-source quota into two caches
  - Use `ContextTrigger` as the context entry
  - Use `ContextContentBody` to show context-window occupancy, breakdown, cache hit rate, and Coding Plan `Usage Remaining`
  - The cache hit rate shows only when the main-turn cumulative hit rate is at least 78%; lower values are not shown in the compact context panel
  - The Coding Plan usage inside the input-box context renders independently, not reusing the sidebar menu panel UI
- `packages/ui/src/components/ai-elements/context.tsx`
  - Added a 0-cap guard, preventing invalid progress percentages
  - Switched to formatting percentages, compact numbers, and currency following the current environment locale
- `packages/ui/src/CodingPlanUsageRemainingPanel.tsx`
  - Carries the remaining-quota number-row display and provider switching shared by the Usage page / input-box context
  - Exports the entitlement/state parsing utilities so the input-box context reuses the data semantics
  - The three Coding Plan quota progress bars in the input-box context menu use the usage chart blue, green, purple in order, i.e. `--color-usage-chart-1` / `--color-usage-chart-2` / `--color-usage-chart-3`
  - The Coding Plan quota progress bars in the input-box context menu use the compact height of the settings page Start Plan, `h-1.5`
  - The Coding Plan progress bar text in the input-box context menu stacks vertically: subtle label, `percent · reset`, where the percentage uses mono and the reset time uses `text-ui-xs` without mono
  - The Coding Plan usage in the input-box context menu adapts its column count to the displayable quota count: 1 item shows 1 column, 2 items 2 columns, 3 items 3 columns; a single item keeps the compact vertical structure of label, remaining percentage, progress bar
  - The Coding Plan section in the input-box context menu follows the body padding, no longer using the footer-style expanded margins and top border separator
  - The Coding Plan title row in the input-box context menu reuses the compact title style of `Context window`, no longer using a separate header separator layer
  - The Start Plan `Today's balance` in the input-box context menu renders independently, not reusing the settings page `StartPlanBalanceCard` or the Coding Plan panel components; the layout follows the Coding Plan's compact title, meter, and separation rhythm
  - The Start Plan `Today's balance` in the input-box context menu shows only when the current model belongs to a Start Plan provider, and an `Upgrade` button on the right of the title goes straight to that Start Plan provider's plan upgrade entry
  - The Start Plan `Upgrade` button in the input-box context menu follows the settings page Start Plan upgrade button: with an active discount it uses the gradient rounded pill style and shows the discount badge
  - The Start Plan `Today's balance` in the input-box context menu shows the remaining percentage, renew time, and progress bar, where the renew time comes first from `subscription.details[0].renewTime`, falling back to the balance item's `nextResetTime`; for today only the time shows, formatted as `99% · 23:02`, otherwise date and time, formatted as `99% · Jun 15 23:02`; used, remaining, or total amounts are not shown, the progress bar height uses `h-1.5`, and the progress bar keeps the `success` green
  - The Start Plan balance in the input-box context menu adapts its column count to the displayable model quota count: 1 item shows 1 column, 2 items 2 columns, 3 items 3 columns; a single item keeps the compact vertical structure of model label, remaining percentage, progress bar
  - The `Context windows` and `Coding Plan` section titles both use `text-ui-base`
  - The used / total summary on the right of the `Context windows` title uses localized compact token units; English uses uppercase `K` / `M` / `B`, Chinese uses `万` / `亿`
  - The `Context windows` progress segment color scale is based on the Coding Plan blue `--color-usage-chart-1`, getting lighter level by level in share order
  - The Coding Plan details entry in the input-box context menu shows as a link-styled `More` text with a right arrow
  - Clicking the Coding Plan `More` entry in the input-box context menu closes the context panel first, then opens the usage details, avoiding leftover overlays after the jump
  - The Coding Plan in the input-box context menu shows the top separator line and top spacing only when the `Context windows` usage section was already shown above
  - When a Coding Plan reset opportunity becomes available, the context trigger reuses the project's unified `ControlHintTooltip` and its default offset, and enables the `standalone` Provider boundary in the wrapper to support standalone SSR/test rendering; the Tooltip immediately pins showing the gift icon and `{count} reset quotas`; after the user hovers, focuses, or taps to open the context panel, the first reminder collapses for this window; the business layer only controls display state and rich content, never composing the underlying Tooltip primitives directly
  - When the same opportunity's earliest expiry enters the last 3 minutes, the Tooltip pins again showing the alarm icon and a live countdown `reset quota expires {time}`; if the first reminder has not collapsed yet, it switches in place to the expiring reminder
  - The gift icon uses the theme semantic success color, and the expiring alarm uses the theme semantic warning color; the countdown `{time}` in the expiring text uses a fixed `h-3.5` (14px), `text-ui-xs px-1.5`, a light warning background, warning text, and `tabular-nums` compact pill styling; the alarm keeps swinging side to side and stays still under `prefers-reduced-motion`; once the expiring reminder is viewed it never repeats for the same opportunity, and it collapses immediately when the opportunity lapses, the quota is full, or it expires
  - The Context circular trigger button independently expresses the current opportunity state: with a valid opportunity and more than 3 minutes remaining it uses only the success foreground color with no status background, switching to a light warning background and warning foreground in the last 3 minutes; the user closing the Tooltip does not clear the button state color, and the default color returns after the opportunity lapses or expires
  - The context trigger Tooltip shows only one state at a time, with priority "resetting/reset done" > "expiring opportunity" > "first opportunity"; the Tooltip only reminds, and the reset action still happens in the context panel
  - Both the first and expiring opportunity Tooltips provide a circular close button on the right; closing only marks the current stage as read, without opening the context panel or affecting the opportunity itself; the read state is shared by the current renderer window, so after switching sessions or remounting the session component, the same stage of the same `sourceKey + earliestExpiresAt` opportunity never shows again; this state is not persisted and does not cross windows, and a new expiry time still reminds as a new opportunity; the button reuses the shared `Button`'s `icon-xs` size overridden to `rounded-full`, uses no negative margin, and uses the `关闭提醒` / `Dismiss reminder` accessibility labels
  - In the expiring reminder the alarm and text keep `gap-1.5`, and the countdown text group and the close button use `gap-0`, avoiding extra gaps on the right
  - The opportunity reminder content follows the model Tooltip's `text-ui-sm` font size; since the circular close button is fixed at `20px`, the reminder Tooltip uses `bg-background py-0.5 pr-0.5`, aligning its overall size with the model Tooltip and using the page background color
- `packages/ui/src/i18n/locales/en-US.ts`
- `packages/ui/src/i18n/locales/zh-CN.ts`
  - Added the hover card description copy

## Result

- The bottom of the input bar keeps the simple context entry
- On hover the user can see a fuller context explanation and the current Coding Plan remaining quota
- The component form stays consistent with the `elements.ai-sdk` context docs
