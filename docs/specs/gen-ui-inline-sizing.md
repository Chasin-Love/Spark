# Gen UI inline content height measurement and scrollbar

## Behavior

The Gen UI root document uniformly hides the native scrollbar and reserves no width for it. This only applies to `html` and
`body`; it does not modify scroll areas inside author components, and does not disable whole-page scrolling via `overflow: hidden`.
Ordinary inline content expands to its real content height, with scrolling handled by the outer conversation; at the existing 10000px cap or
in the enlarged viewport, the original content access is kept, with no new prompts or display modes.

## Measurement and ownership

```text
内容尺寸 / 根子节点 / 视口宽度变化
  → guest 合并到下一动画帧，读取内容几何（不写根节点高度）
  → 既有 ui/notifications/size-changed
  → Gen UI page owner 更新内联高度
  → 浏览器布局；仅由视口高度驱动的等量变化不再次上报
```

- The guest is the single source of content measurement; it replaces SDK auto-sizing and does not keep two sets of observers in parallel.
- Root-level script, style, and tooltip are excluded. With one content root node, its bounds and scrollHeight are combined;
  with multiple root nodes, the lowest content bounds are used; plain text uses a Range. Body top/bottom padding is counted only once.
- A ResizeObserver watches body and the content root nodes; a MutationObserver updates the set of observed root nodes;
  resize handles viewport changes. Removed nodes are unobserved, and page unload disconnects the observers and cancels pending frames.
- At the same width, when the content increment exactly equals the viewport height increment, no feedback is reported, avoiding vh / percentage heights
  growing endlessly as the host resizes. While enlarged, the host keeps the body placeholder; it re-measures after collapsing.
- The root scrollbar hiding style is injected uniformly by the sandbox document assembly; author fragments need no changes; MCP Apps and standalone
  HTML exports are unaffected by this style.

## Problem evidence and boundaries

When a tab switches from short content to a chart, the guest overflows first and the host grows afterward; even when scrollHeight and
clientHeight are already equal and the scroll distance is 0, the root scrollbar can still keep a 15px width. Temporarily hiding then
restoring overflow clears that state, but switching tabs again reproduces it. The old SDK measurement temporarily set the html
height to max-content; the new measurement only reads content geometry, avoiding layout changes introduced by measurement itself.

The implementation only touches the desktop plugin-sandbox display layer, keeping the existing sizing protocol, host height cap, and
enlarge logic. Current Gen UI registration requires the desktop sandbox; no Web/phone rendering path is added. Narrow-screen
reflow uses the same measurement logic. No theme colors, copy, platform branches, or session message flow changes; desktop
continuous and phone replayable and remote workspace routing keep their original boundaries.

## Regression matrix

Append real Electron cases to the existing `node packages/desktop/scripts/gen-ui-e2e.mjs`:

| Scenario                                   | Assertion                                    |
| ------------------------------------------ | -------------------------------------------- |
| Short tab ↔ SVG chart at fractional pixel height, switched repeatedly | container grows/shrinks promptly, content complete, root scrollbar takes no width |
| Desktop width and 390px narrow screen, light/dark themes | height measurement correct after reflow, no horizontal overflow |
| Nested content add/remove, root-level tooltip | content changes update height, tooltip does not stretch the body |
| Real wheel sent with the mouse inside the chart | outer conversation scrolls, guest scrollY stays 0 |
| Enlarge / collapse                          | same guest kept, body placeholder and post-collapse measurement correct |
| Root node measurement process               | never modifies html.style.height; no continuous size feedback |
| vh-dependent height                         | host size updates produce no infinite growth |
| Height beyond 10000px                       | existing cap and scrollable content access still hold, shrink works after removal |

Protocol assembly unit tests verify the root scrollbar style comes after author content and is never injected into MCP documents.
