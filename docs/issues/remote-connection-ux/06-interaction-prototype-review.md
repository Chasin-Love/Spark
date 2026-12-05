# 06 — Interaction Prototype and Review

Status: done

**Parent spec:** [Remote Connection Interaction and Visual Experience Optimization](./01-remote-connection-ux-optimization.md)

**Blocked by:** None, can start immediately.

**Behavior to deliver:**

Mount a temporary prototype page in `pnpm dev:web` so the user can judge whether the new interaction "works well and looks good" before formal implementation.

- **Approach**: the prototype directly uses the project's real design tokens and base components with all data hardcoded, and can switch between light and dark themes, 264px sidebar width and 900px window.
- **Purpose**: the review conclusion decides what [10](./10-three-screen-wizard-and-selection.md) through [13](./13-settings-device-cards-and-updates.md) are implemented to look like.
- **Not merged**: the prototype code is not merged.

Scope:

- **Three-screen wizard**: the select, connecting and pick-directory screens, including these states:
  - Missing password
  - Install confirmation
  - Authentication failure
  - Connection refused
  - Deploy-stage failure
  - Already-online reuse hint
- **Sidebar**:
  - The project row's 5 states and detail card
  - The sidebar progress row after collapsing the wizard
- **Conversation area**: disconnect banner and input box
- **Settings page**:
  - Device card
  - Unfinished connections
  - Update banner (one optional-update and one mandatory-update variant)
- **Screenshot comparison**: the local dev walkthrough environment is still kept, so it can be compared side by side with the walkthrough screenshots.

Acceptance criteria:

- [x] The prototype page covers every interface and state listed above.
- [x] Screenshots cover both light and dark themes and both 264px-sidebar and 900px-window sizes, compared side by side with the walkthrough screenshots. Screenshots are stored in a temporary directory, not committed.
- [x] User review passed. The review conclusion is appended to this ticket's trailing `## Comments`.
- [x] If the review changed settled interaction decisions, the corresponding fact specs were updated in sync and noted in the affected tickets.
- [x] No prototype code entered any commit; the workspace stays clean.

## Comments

### Review Conclusion (2026-09-27, approved overall by the user)

The prototype hung off the `?prototype=remote-ux` temporary entry of `pnpm dev:web`, covering every in-scope interface and state: 8 sidebar states, 12 wizard states and 4 settings-page states. Screenshots cover light/dark themes x 1440px window (264px sidebar) / 900px window, 96 in total, plus 24 side-by-side comparisons with walkthrough screenshots, all placed in a local temporary directory, not committed. After review the prototype code was deleted and entered no commit.

**Implement per the prototype**: the layout, information hierarchy, spacing and semantic colors of tickets 10 through 13 follow the prototype; the key points are below.

- **Wizard**: a three-segment progress hint at the top (Select Device → Connect → Select Directory); height adapts to content, scrolling inside the dialog when the list is too long.
- **Select screen**: one searchable list, grouped by "Saved Devices / Hosts in SSH config / WSL Distributions (Windows only) / Running Containers"; saved devices show their state on the right, with recent directories listed as chips below; the bottom has 「新建 SSH 连接」 (New SSH Connection) and a manual-input entry; the footer hints at keyboard operations.
- **New SSH form**: host on its own row, username and port side by side; auth method as segmented buttons; password field with show/hide; 「高级选项」 (Advanced Options) collapsed; footer left 「返回列表」 (Back to List), right 「连接」 (Connect).
- **Connecting screen**: title is the device name plus a type tag, with a monospaced address line below; stages shown as a vertical list with connecting lines, completed items show elapsed time, the current item is bold; the install stage lists sub-steps inside, with progress bar, transferred size, speed and remaining time during upload; waiting points (password, install confirmation) and errors are embedded directly under the corresponding stage; logs are collapsed by default and expand on failure, and 「复制日志」 (Copy Log) only appears after expansion.
- **Pick-directory screen**: the boundary note is a dismissible one-line hint; two chip rows for "Recent / Remote Records"; a path bar plus a directory list, with "Will open <full path>" shown at the bottom; footer left 「稍后选择」 (Choose Later), right 「打开此目录」 (Open This Directory); the device can be renamed directly under the title, showing 「已保存」 (Saved) after saving.
- **Sidebar**: the project row has only one status-icon slot; when online it shows the device name in secondary text color, otherwise a semantic-color short status pill; row-end actions only appear on hover or focus. The detail card anchors to the whole row and pops out from the sidebar's right edge without covering row-end actions: the title row's right side holds the status tag, below it the reason block, divider, device/connection/path and action rows.
- **Conversation area**: the top banner uses a semantic-color background as a whole block; a neutral state's title uses the primary text color; the input box keeps its draft, and the reason it cannot send is written next to the send button.

**Different from the parent spec, this conclusion governs**

1. **The collapsed progress row** becomes a two-line small card: the first line is "Connecting to <device name>..." with a percentage, the second line is the current stage, with a progress bar below. The single-line form does not fit a 264px sidebar. After failure it stays as a danger-color card stating the reason, clickable to view. Affects [10](./10-three-screen-wizard-and-selection.md).
2. **Authentication failure** re-enters the password or private-key passphrase in place on the connecting screen, using the same interaction as "password needed"; only when the username or private-key file must change does it return to the form. The UX spec's error-classification table was updated in sync. Affects [11](./11-connecting-and-directory-screens.md).
3. **Stage names**: "Confirm Connection" was renamed to "Identify Device", because the original name sounded like it was waiting for user confirmation; the "Connection Ready" stage was removed - on success it goes straight to the pick-directory screen or opens the project by intent. Affects [11](./11-connecting-and-directory-screens.md).
4. **The secondary action on deploy failure** copy changed to "Download Directly on the Device Instead". The UX spec was updated in sync. Affects [11](./11-connecting-and-directory-screens.md).

**Existing implementation needs correction** (the prototype was drawn as the target state)

5. The device status tag concatenates the state and recovery progress directly, showing "Connecting, auto-recovering connection (2/3)"; it should read "Connecting · Auto-recover 2/3". Affects [12](./12-sidebar-header-and-menus.md), [13](./13-settings-device-cards-and-updates.md).
6. The project row needs the short recovery copy "Auto-recover 2/3"; the full sentence only goes in the detail card. Affects [12](./12-sidebar-header-and-menus.md).
7. The connection description currently outputs `DOCKER · …`; it should use normal casing `Docker · …`. Affects [12](./12-sidebar-header-and-menus.md), [13](./13-settings-device-cards-and-updates.md).

**Confirmed visual tradeoffs**

8. The primary actions on device cards (connect, retry, update remote, etc.) uniformly use outlined buttons, with urgency conveyed by the status tag and in-card banner; on the settings page only 「新建连接」 (New Connection) is a solid primary button. Affects [13](./13-settings-device-cards-and-updates.md).
9. **Mandatory update**: status tag + warning-color banner explaining the version and impact + 「更新远端」 (Update Remote) at the card's top right; the banner does not repeat the button inside. **Optional update**: a neutral banner with 「稍后 / 更新」 (Later / Update). Affects [13](./13-settings-device-cards-and-updates.md).
10. **Other connections**: the card's second line marks "Current · Default"; the expanded area lists only the other connections, with 「设为默认 / 删除」 (Set as Default / Delete) always shown, not hover-dependent. Affects [13](./13-settings-device-cards-and-updates.md).
11. **Two conversation-area presentations**: on connection failure or reconnecting, already-loaded content stays in a faded read-only form (still bound by the "no new cache owner" constraint); on explicit disconnect with no loaded content, a "Device not connected; continue this session after connecting" placeholder shows. Affects [08](./08-disconnect-experience-and-in-place-reconnect.md).

**Not covered by the prototype**: the English UI, the select screen's ↑↓ keyboard navigation, and the WSL and Docker stage copy (only SSH was drawn), handled by [11](./11-connecting-and-directory-screens.md) and [14](./14-visual-polish-and-accessibility.md) respectively.
