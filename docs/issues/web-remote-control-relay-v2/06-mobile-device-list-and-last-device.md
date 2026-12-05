# 06 - Mobile Device List and Last-Device Direct Connect

**What to build:** When a logged-in phone opens `/remote/v4` directly without scanning (no `sid`): prefer auto-connecting to the most recently used desktop that is currently online; otherwise show the current account's device list, online devices pinned on top sorted by name, offline devices grayed and unclickable, with manual refresh and auto-refresh on returning to the foreground; after picking a device, the URL writes back `sid`/`mid`/`name` and connects, so refreshing the page restores directly. The connection failure page's "choose another device" entry works.

**Blocked by:** 05

**Status:** in-progress

**Parent:** [Web remote over Relay V2: phone connects to desktop after login](./01-relay-v2-login-pairing.md)

## Acceptance Criteria

- [x] Docs first: `relay-v2-pairing.md` gains the landing rules with no `sid` (last device → list), list sorting and refresh strategy, URL write-back rules; plus the device list page's text wireframe and copy table (header and switch-account entry, list item content layout, online marker, offline graying, empty state, refresh button placement), **entering implementation only after user confirmation**.
- [x] No `sid`: read the last device sid from localStorage, call the device list API and connect directly if online; if offline or no record, render the device list page.
- [x] Device list page: fetch once on entry, manual refresh, and re-fetch on `visibilitychange` back to foreground, no polling; online devices pinned on top sorted by `meta.name`, offline devices grayed and unclickable showing the first 8 chars of `device_mid`; a clear notice when the list is empty. The page is a standalone fullscreen page before connecting, same layout narrow and wide, not entering the `Root`/sidebar shell, reusing the login page style and `zai-dark` default theme, with zh-CN/en-US copy complete.
- [x] After picking a device, `history.replaceState` writes back `sid`, `mid` (from the list's `device_mid`), `name`, keeping the original `app_version`; the last sid is written to localStorage; existing local state keyed by sid stays usable; refreshing the page restores via 05's with-sid path.
- [x] The failure page's "choose another device" action enters the list page; both actions of the `device-not-owned` page work.
- [x] Visual check: after implementation, provide a device list page screenshot matrix (online/offline mixed, empty list; narrow/wide × dark/light themes × zh-CN/en-US), reusing 05's pending screenshot cases.
- [x] Tests (pre-orchestration module + fake device API): last-device online/offline routing, sorting rules, the three refresh triggers, URL write-back and localStorage write, empty list; list page component render tests cover online/offline/empty states.
- [ ] Real-device acceptance in the test environment: open codeless, pick a device and connect, refresh recovery, account mismatch and account switching when logged in with another account; record in the `relay-v2-pairing.md` acceptance section.
- [x] `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed` and affected unit tests pass.

## Comments

- 2026-09-19: The user confirmed the wireframe, bilingual copy and behavior plan of [section 06 of the pairing spec](../../web-remote-control/relay-v2-pairing.md#手机设备列表与最近设备06); implementation and tests were completed along the pre-orchestration, fake device API and page render seams.
- Local acceptance: Web 33 files 312 items, browser 41 items, version recovery 6 scenario groups passed; the device list's 16 screenshots are under `.tmp/remote-login-v2-e2e/`, including the `device-matrix.html` / `device-matrix.png` overview and the `index.html` raw matrix index. typecheck, lint (60 existing warnings / 0 errors), architecture, desktop E2E typecheck, Web V4 生产构建通过。
- Dual-axis review: Standards' long-list scroll and focus findings, and Spec's offline background and button corner findings, were all fixed and re-reviewed; after adding the Web Tailwind scan declaration, browser computed styles verify the offline background actually applies.
- Real-phone and test-environment OAuth/OSS acceptance not yet done. Full unit tests: 18,002 passed, 3 failed, 12 skipped, plus 1 exit exception; targeted reruns of the process/desktop transport/exit-exception tests passed, but the existing `feedback-upload-privacy.test.ts` path audit still fails. Per the root AGENTS it stays `in-progress`, changes kept, no auto commit; the implementations or tests of these existing failures were not modified.
- 2026-09-22: The user confirmed offline devices now show the device name this phone remembers (no longer "unnamed device"); spec section 06 gained a "locally remembered device name" subsection; the original "do not cache historical online names" rule was reversed, and the matching unit tests now assert the remembered name is kept and the connection is not.
