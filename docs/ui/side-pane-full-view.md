# Side Pane full view

Status: implemented (2026-10-16), E2E promoted (2026-10-17): `ui-shell/panels/side-pane-full-view.test.ts`, `conversation-session/branching/conversation-session-side-pane-full-view.test.ts`. Desktop Electron only; ordinary Web and the phone remote control `/remote` offer no entry. Code module: `packages/ui/src/side-pane-full-view/` (managed, see its `CONTRACT.md`).

## Goal

The right panel can temporarily fill the whole area except the left task list. The middle conversation area no longer takes layout space; the conversation becomes the first tab in the panel tab bar, with a floating input window above the panel tabs. The left task list and the top-left button group (toggle sidebar, back, forward, new conversation) stay as they were.

## Entry and exit

| Action                                                                     | Result                                                   |
| -------------------------------------------------------------------------- | -------------------------------------------------------- |
| Button 「进入完整视图」 (Enter full view) at the panel's top right (left of the panel toggle), `⇧⌘F` / `Ctrl+Shift+F` | Enter full view; the current tab stays a panel tab and the floating window is collapsed |
| The same button (now 「退出完整视图」, Exit full view), the same shortcut  | Exit full view and return to the original three-column layout |
| Panel toggle ◫                                                             | Close the panel and exit full view; reopening the panel does not return to full view |
| Close the last panel tab                                                   | The panel collapses by the existing rule and full view exits |
| Press the shortcut while the panel is closed                               | Open the panel and enter full view                       |

- The shortcut command id is `toggleSidePaneFullView`, and the key can be changed on the settings page; the Web side registers no handler and does not show it on the settings page.
- Exiting full view modifies no original state: sidebar visibility, sidebar width, panel width and terminal open/close all keep their values from before entering.

## Layout

```
普通视图                                   完整视图
┌────────┬────────────────┬────────────┐   ┌────────┬───────────────────────────────┐
│ 任务列表 │ WorkspaceHeader │ [tabs][⤢][◫] │   │ 任务列表 │ [💬 对话][tab…][+]   [⤡][◫] │
│        │ 对话            │ 面板内容      │   │        │ 面板内容（或对话全宽）           │
│        │ 终端            │             │   │        │              ┌─────────────┐ │
└────────┴────────────────┴────────────┘   │        │              │ 浮动输入框    │ │
                                           └────────┴──────────────┴─────────────┴─┘
```

- The left task list and the top-left button group show as usual, and the sidebar toggle works as usual. When the sidebar is collapsed, the left of the tab bar leaves room for the button group by the same rule as `WorkspaceHeader`; when the sidebar is expanded there is no room left.
- `WorkspaceHeader` is not shown; the panel tab bar replaces it as the content area's top bar; the Windows/Linux window buttons stay at the panel's top right.
- The conversation tab is fixed in first place: chat icon + current task title (a draft shows 「新任务」, New task), it cannot be closed or dragged to reorder, and has no 「⋯」 menu (the task menu stays in the title bar after leaving full view). The tab bar is the window drag region (`app-region: drag`), and the conversation tab must be explicitly marked `no-drag`, otherwise a real mouse click is treated as dragging the window.
- Click the conversation tab: the conversation shows at full width in the panel content area (including the bottom terminal). Click any panel tab: that tab shows, and the floating input window appears.
- When switching between the conversation tab and a panel tab, the host position and size are set directly before painting, and the input box and answer bubble must not shrink from the full-page size or move across the screen. The floating window's internal expand, collapse, focusing the action bar and the snap after a drag release keep local transitions; minimize and restore keep the existing scale fade-in. The single instance and draft-keeping rules are unchanged.
- The panel frame in full view is `absolute inset-0 z-0`: it only creates its own stacking context and does not raise the level. Plugin UI pages are not in the panel DOM but sit in a fixed parking layer at the end of `body` (`[data-sandbox-page-parking]`, no z-index) and are placed by the coordinates of the tab placeholder element; if the frame used a positive z-index, it would paint an opaque background over the plugin page. The conversation content is all in the host (`fixed z-30`), and the floating window stays above the plugin page.
- When the panel expands with an empty tab set, `useAppPanels` creates a 「新标签页」 (New tab) tab (see `docs/ui/side-pane-tabs.md`), and full view follows this; in the instant before it is created the content area shows the same start page, and the tab bar has only the conversation tab and 「+」.

## Single instance principle

The conversation area keeps only one `SessionPane` instance. Full view only changes how its container is positioned, without moving the DOM, remounting or duplicating a second composer.

```
WorkspaceShellLayout（React 树结构在三种形态下相同）
└─ #content / ResizablePanelGroup（已保存的面板占比不改）
   ├─ conversation-column
   │   └─ 完整视图宿主（固定存在的包装层）
   │       ├─ 普通视图：静态布局，h-full
   │       ├─ 完整视图 + 对话 tab：position: fixed，铺满面板内容区（slot）
   │       └─ 完整视图 + 面板 tab：position: fixed，按吸附位置浮在 slot 内
   ├─ ResizableHandle：完整视图中隐藏
   └─ 面板 panel：完整视图中占满宽度
```

Reasons:

- When two composers are bound to the same session, each holds its own draft copy and the last writer overwrites the other; the attachment upload controller is also kept per instance.
- Changing the container remounts SessionPane and loses scroll position, focus and in-flight attachments.
- Permission / Q&A cards depend on the conversation context and must stay inside the original React tree.
- Esc to stop works only when focus is inside the conversation DOM, and the floating window is still the same DOM, so pressing Esc in a browser tab does not stop the agent.
- The embedded browser is a DOM `<webview>`, so an HTML floating layer can cover the web page.

The slot is the content area below the panel tab bar. The host reads the slot's window coordinates through ResizeObserver and writes them to the host style; this is only a DOM layout projection, not business state.

Panel width: full view does not change the flex managed by react-resizable-panels; the panel frame becomes `absolute inset-0`, with the PanelGroup as the positioning container filling the whole row. The library computes the group size from the sum of each panel's `offsetWidth`, and if CSS squeezed the conversation column to 0, the group size would be 0 when the panel expands from collapsed, and resize would fail.

## State ownership

```
按 session 记忆：taskSidePaneMemory.sidePaneFullViewByOwner[ownerTaskId ?? "__draft__"]
└─ { surface: "conversation" | "side-pane", floating: "collapsed" | "expanded" | "minimized" } | 缺省

全局偏好：localStorage「spark:side-pane-full-view:floating-anchor」
└─ 7 个吸附位置之一，默认 bottom-right

宿主组件内临时状态（不记忆）
└─ 拖动中的坐标、操作栏是否显示、底部输入区高度

只读派生
├─ 完整视图生效 = 桌面 && 非远控 && 面板打开 && 当前 owner 有记录
├─ WorkspaceHeader 显示 = !完整视图生效
└─ 浮窗显示 = 完整视图生效 && surface === "side-pane"
```

- The owner is the same as `sidePaneCollapsedByOwner`: a real task uses taskId, a draft uses `__draft__`. Switching away and back to the same session keeps the full view, the current surface and the floating window form.
- Like panel tabs, it exists only in memory, with LRU by workspace; it is not kept after refreshing or restarting the app.
- When the panel goes from open to closed under the same owner, that owner's record is cleared (◫ and closing the last tab both take this path). When switching owners, a change in panel open/close clears no record.
- The automatic collapse policy when the window narrows takes effect only in the ordinary view; in full view the conversation is positioned by the host, and the conversation column width does not represent the visible conversation area, so the panel or sidebar must not be collapsed on that basis.

## Floating input window

The floating window has two layers: the input box itself in front, and a drawer behind. In the collapsed state only the input box is visible, with no outer border or margin; the drawer hides behind the input box, slides up from behind it when focused to reveal the action bar, and when expanded the drawer keeps growing upward, holding a narrow message stream.

```
 收起（失焦）             收起 + 操作栏（聚焦）          展开
                        ┌──────────────────────┐   ┌──────────────────────┐
                        │ [−] [⌃] ◌        [⠿] │   │ [−] [⌄] ◌        [⠿] │
                        │╭────────────────────╮│   │ 窄消息流               │
 ╭────────────────────╮ ││[+] 输入…   [控件][↑]││   │╭────────────────────╮│
 │[+] 输入…   [控件][↑]│ │╰────────────────────╯│   ││[+] 输入…   [控件][↑]││
 ╰────────────────────╯ └──────────────────────┘   │╰────────────────────╯│
                          ▲ 抽屉从输入框后面向上滑出    └──────────────────────┘

 ◌ = 对话运行中的 loading，空闲时不显示
 焦点进入浮窗 ─▶ 抽屉滑出（收起 + 操作栏）；焦点离开浮窗 ─▶ 抽屉收回输入框后面
 点 [⌃] ─▶ 展开；点 [⌄] ─▶ 收起
 任一形态 ──「−」或菜单「最小化编辑器」──▶ 最小化（圆形按钮，显示运行状态）
 圆形按钮 ── 点击 ──▶ 收起 + 操作栏，输入框获得焦点
 最小化时出现新的权限 / 问答请求 ──▶ 自动恢复为收起态，卡片替换输入框
 拖 ⠿ 或拖圆形按钮 ── 松手 ──▶ 吸附到最近的位置
```

- Input box layer: only the bottom input area of SessionPane (`data-v4-composer-dock`) is exposed; in the floating form the input area has no inner padding, the input box shell is the outermost layer of the floating window, and has `shadow-lg`. The inner SessionPane keeps the fixed height of the expanded state and sticks to the bottom; the content above the input area is cropped but still mounted. When a permission / Q&A card appears the input area grows taller and the floating window grows with it, the same behavior as the desktop main conversation.
- In the floating form the input area is not inside the message scroll container: it is still the same DOM node (not remounted), but changes from sticky to sticking to the bottom relative to the timeline root node; the bottom edge of the scroll container yields "input area height + 12px", the message bottom leaves another 16px of blank, and the scrollbar stops above the input box and no longer extends behind it. In the floating form the message layer adds no bottom fade mask (messages do not pass through the input box). The conversation tab and the ordinary view still use the sticky input area.
- In the floating form the conversation does not use the empty-session centered layout, the input area always sticks to the bottom, and neither the draft recommendation hints nor the draft's top 「选择项目 / 分支」 (Select project / branch) bar show (switch to the conversation tab to choose a project).
- In the floating form the input box is a single-row layout: `[+] [input area] [mode / model controls] [send]` are on the same row. The input area takes at least half the width; when the controls do not fit, the main input toolbar's step-by-step collapse rule is followed (text first, finally icons only). When text exceeds one line the input area grows upward and the left and right buttons stick to the bottom. Attachments and other `topContent` take a whole row above the input row by themselves.
- The single-row and the ordinary two-row layouts share the same DOM tree and only switch styles: the editor node position does not change, switching between the floating window and the conversation tab does not remount the editor, and the draft, cursor and undo history are all kept. Only the 「+」 menu button changes position and remounts.
- Running placeholder: when the conversation is running in the floating form, the input box placeholder shows 「工作中 {时长}」 (Working {duration}) (`chat.history.workingFor`); the duration comes from `workStatus.durationMs` (refreshed every second), the floating placeholder keeps a whole-second summary, the bottom of the message stream uses tenths of a second, and the top running label no longer shows it; the placeholder uses a formatting function (`formatConversationWorkDuration`, with day / hour / minute / second suffixes, at most two segments). Before a duration exists the original placeholder is kept; the conversation tab and the ordinary view are unchanged.
- Answer bubble: in the floating form, when a round of answer ends (a finished turn appears, whose final answer is complete and which differs from the baseline), a bubble shows above the floating window (below it when at a top snap position), showing only the first two lines of the answer body as plain text, without icon or title. Baseline: when the floating window first sees a session, finished turns count as seen and a running turn does not; the baseline is cleared on leaving the floating form and rebuilt on returning, so an answer already seen in the conversation tab does not pop up. It is not required to see "running": a replay or a very fast answer may go from not started to finished within a single render.
  - There are only two ways to dismiss the bubble: click the top-left ×; click the bubble itself (which also switches the floating window to the expanded state showing the message stream). Sending the next message keeps the bubble, and after the next round of answer ends it is replaced by the new answer.
  - The bubble is recorded per session (in memory only), and is still there after switching away and back; it shows only in the collapsed state, and is hidden but not cleared in the expanded and minimized states.
  - Single data source: the last turn (render unit) of the timeline gives the turnKey, running state, running duration and final answer together, reported once through `reportFloatingStatus`, avoiding inconsistent ordering when the running state and the answer come from two sources.
- Drawer layer: the same width as the input box, `rounded-2xl`, `bg-background`, `border-border`, `shadow-lg`. When unfocused it hides entirely behind the input box; when the action bar is visible it keeps extending down to the bottom edge of the input box, with both side borders continuous to the bottom, and what shows beyond the input box's top rounded corners is the drawer background (if the drawer reached only a short way behind the input box, the drawer's bottom corners and the input box's top corners would form a notch). The height transitions with the floating window size, giving the effect of sliding out from behind the input box.
- The action bar has only buttons: 「−」 on the left to minimize, 「⌃ / ⌄」 to expand or collapse the message stream, and ⠿ on the right is a drag handle and menu in one. The task title is not shown (the title is on the conversation tab). While the conversation is running (`snapshot.control.canStop`, the same state source as the round button), a spinning loading icon shows to the right of 「⌃ / ⌄」, and not when idle. The blank area of the action bar has no click behavior, and pressing it does not take focus from the input box.
- In the collapsed state the action bar shows only when the floating window has focus or a menu is open; in the expanded state it always shows.
- ⠿ hover hint 「拖动以移动 · 点击查看选项」 (Drag to move, click for options). Clicking (movement under 4px) opens the menu: 「在完整视图中打开」 (Open in full view) switches to the conversation tab; 「最小化编辑器」 (Minimize editor) enters minimized. When dragged beyond 4px the floating window follows the pointer and snaps on release. A click in the ⠿ menu portal bubbles along the React tree, so the action bar container must not carry click behavior.
- When switching between minimized and restored, the floating window size is set directly with no width/height transition; instead it scales from the snap corner where the round button sits (0.92 → 1) and fades in, 150ms. While minimized the input layer keeps the floating-window-width layout (invisible) and does not reflow with the 48px button. Reason: when the width transitions from 48px to 560px the single-row input box wraps into several lines, the measured input area height first grows then shrinks back, and the floating window background would first grow taller then fall down.
- Snap positions: top-left, top-right, middle-left, middle-right, bottom-left, bottom-middle, bottom-right; 16px from the slot edge. Top positions expand downward, bottom positions expand upward, and middle positions are centered.
- The expanded state is 560px wide and min(640px, slot height − 32px) high, with the message stream scrolling inside the window; the collapsed state has the same width; when the slot is too narrow the width shrinks to slot width − 32px.

## Split pane entry taken offline

This feature also takes offline all entries of the conversation area's split pane (see `docs/v4-split-pane-workbench.md`): task row right-click 「在分屏打开」 (Open in split screen), and dragging a task row to the conversation area edge to create a split. Dragging a task row onto a project to move the task is still kept. An already existing split layout can still be shown and closed normally. The full view floating window shows only the currently focused pane.

## Verification

- Unit tests: snap position computation, nearest snap point, owner memory and exit rules, shortcut table.
- Desktop E2E (formal): see the SPFV cases in `docs/testing/side-pane-tabs-e2e-case-catalog.md`.
