# Workspace Resize Auto Collapse

## Background

The Workspace main UI has a left sidebar, chat conversation, bottom terminal and right side pane. When the user shrinks the desktop window, the conversation is the core area squeezed first, so the auto-collapse policy keys on the actual width of `ResizablePanel(id="conversation")`.

## Policy

- Only respond to user-triggered `window.resize`; do not listen to the conversation's own `ResizeObserver`, so a panel the user just opened manually is not closed again at once.
- After each window resize, read the conversation panel's actual width instead of using `window.innerWidth` directly.
- When the right side pane is open and conversation width is under `480px`, auto-collapse the side pane.
- When the left sidebar is open and conversation width is under `360px`, auto-collapse the sidebar.
- Auto-collapse only fires when narrowing; it does not auto-restore after widening, and the user reopens manually with the existing buttons or shortcuts.
- Side pane auto-collapse only hides the container without closing tabs, so browser, Git and preview panel contents are not lost.

## Compatibility Boundary

- Desktop and Web desktop reuse the same conversation panel listener.
- Mobile remote control currently uses its own overlay / mobile shell and does not rely on this desktop split-pane policy.
- The policy does not change the Spark session / task realtime message stream and does not touch the `desktop-continuous` / `web-remote-replayable` transport boundary.
