# Workspace Sidebar Footer

## Goal

Unify the account-area interaction at the bottom of the workspace sidebar and the Settings sidebar, so the two entry points never behave inconsistently.

## Current behavior

- When logged out, the avatar area and copy both show `Login`, and clicking opens the login dialog directly.
- When logged in, the avatar area shows the current username and is no longer treated as the login entry.
- After the host `update-ready` event arrives, an `Update` button appears to the left of the settings button.
- The settings button opens a unified dropdown menu with language, theme, and login/logout actions.
- The Settings sidebar bottom reuses the same footer component, but its menu no longer repeats the "Settings" entry.
- Coding Plan `Usage Remaining` no longer appears in the footer avatar menu:
  - The footer avatar menu keeps only account, preferences, upgrade/renewal and login/logout action entries.
  - The upgrade/renewal entry always shows; when the current context cannot resolve a provider, it defaults to the Z.ai Coding Plan.
  - Remaining quota details stay on the Usage page and the chat input context popover, so the same information never forms a duplicate entry in the avatar menu.
  - The plan badge only shows at the top of the expanded account menu, next to the username; the sidebar bottom trigger shows only the avatar and username. The badge itself does not open the remaining quota panel.

## User ID display and copy

- Clicking the avatar or username at the sidebar bottom opens the menu; when logged in, the top shows account info: avatar on the left, first row on the right with the username followed by the plan marker, second row with 「ID: {id}」 followed by a separate copy icon button; then a divider leads into the original language, theme and other menu items. The bottom no longer keeps a separate copy-ID menu item. The plan reuses the footer's existing entitlement state and badge; with no valid plan it is not shown, adding no requests or state. The in-menu plan marker uses a light border, transparent background and regular font weight; the two account rows get no extra spacing, with 6px vertical padding.
- The ID uses the `text-ui-sm` size and secondary text color, shown as 「ID: {id}」 in both Chinese and English, with no tag background; clicking the ID text never triggers copy, only the icon button beside it copies, supporting mouse, touch and keyboard activation, with the hover hint 「点击复制用户 ID」. The copy button is transparent by default, showing a background only on hover or keyboard-visible focus, keeping the original hit area. Long usernames and IDs ellipsize on one line, and the copied value is always the full ID.
- The avatar, username and ID reuse the footer's `user`, with no extra account data request or ID persistence. When logged out, the whole account header and its divider are hidden; when the ID is empty, only the ID row is hidden.
- Copy reuses the browser Clipboard API, consistent with existing UI copy actions: click the copy button → write to clipboard → on success show 「用户 ID 已复制」; when unavailable or the write fails, show 「复制失败，请重试」, never falsely reporting success.
- Chinese and English, desktop and mobile Web, Zai Light and Zai Dark all behave consistently.
- Acceptance: only the icon button copies, clicking the ID does not copy, plan and username share a row, the full ID is copied, long IDs truncate but copy in full, keyboard activation works, logged-out/empty ID hides, and clipboard rejection and unavailability show the failure hint.
- Browser candidate case: `packages/ui/test/browser/manual-review/pending/sidebar-user-id.test.mjs` (real footer component, account and platform data from fixtures; not equivalent to Electron host acceptance).

## Implementation locations

- Account area component: `packages/ui/src/WorkspaceSidebarFooter.tsx`
- Settings sidebar mount: `packages/ui/src/SettingsPage.tsx`
- Login dialog entry passthrough: `packages/ui/src/Root.tsx`
- Usage display: `packages/ui/src/WorkspaceSidebarFooterUsageSummary.tsx`
