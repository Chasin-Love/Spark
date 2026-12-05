# Plugin Page Host Layer Click-Through Fix

## Cause and rule

After the handshake timeout the webview is removed, but the sidebar host container keeps its covered area and `pointer-events: auto`, so the empty container intercepts the host's reload button.

The shared page host layer only handles positioning and always uses `pointer-events: none`; the webview inside it explicitly uses `pointer-events: auto`. No new lifecycle states, timers or error branches.

```text
With a webview: mouse → webview → plugin content
Without a webview: mouse passes through the empty container → host reload button
```

MCP Apps and Gen UI share this host layer, so inline, sidebar and popover previews all follow the same click rule. The existing anchor migration, instance cleanup, handshake deadline and reload flow are unchanged.

## Display boundary of the kept-alive sidebar

The plugin page is a standalone overlay attached under body; it must not inherit the host sidebar's opacity, clipping or ancestor page hidden state. Width locking on collapse and DOM retention on tab switch leave the anchor still connected and sized; geometric intersection alone cannot decide whether it should be shown.

The single source of display state is the host: workspace visible, chat main view, sidebar expanded and current tab all hold at once. `WorkspaceShellLayout` projects page visibility, `AnimatedSidePanePanel` merges in the current tab, passing it along `PluginUiSidePane` → model → view → card. The card synchronously unbinds hidden anchors in a layout effect, without waiting for animation or observer callbacks, and without deleting the tab or instance owner.

```text
workspace visible ∧ chat page ∧ sidebar expanded ∧ current tab → bind the display anchor
any condition off → synchronously unbind → inert background surface → the same guest keeps running
conditions restored → rebind → the same guest and in-memory edit state show again
```

A hidden background surface with non-zero size follows the [background execution contract](plugin-ui-background-execution.md): hidden MCP pages are not paused or reclaimed, and the plugin is not asked to report private state. Re-showing does not repeat the handshake.

## Verification

- In real Electron, use a startup-failing test page to trigger the 15-second handshake timeout, wait for the webview to be removed, then click the host reload button with the mouse; exactly one callback fires and one running instance is rebuilt.
- For a normal page, the host hit test must land on the webview; confirm plugin buttons and inputs are operable via Chromium mouse and keyboard events.
- Inline, sidebar and popover previews stay interactive after switching, keeping the same guest.
- In real Electron, use the mouse to collapse the sidebar, switch tabs, leave the chat page and switch workspaces. Keep the real card DOM; assert the background surface is not hit-testable, inert, and the page no longer visible; the two-frame work still completes, edit state and guest identity are kept, and on restore it is interactive with no new registration. Cover light and dark themes.
- An initially hidden sidebar binds no anchors; the page-hidden state of both the desktop and mobile shells is passed to the sidebar. The Web/remote capability fallback keeps being verified.
- Do not substitute DOM `.click()` for mouse hit testing. The failing page is a controlled fixture; it does not mean the original user plugin's startup problem is also fixed.
- No layout, theme, copy or platform capability changes; the Web/phone/remote unsupported fallbacks stay as they are, and continuous/replayable message semantics are unchanged. Runtime evidence is based on the actual execution platform.

Regression entries: `node packages/desktop/scripts/mcp-apps-host-e2e.mjs --managed-only` (timeout reload and lifecycle) and `--storage-only` (real guest interactions in inline, sidebar and preview).
