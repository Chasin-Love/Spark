# Todo 30: Scroll edge affordance on the Provider settings page

> Status: completed
>
> Date: 2026-08-27
>
> Source: real usage feedback on the Provider settings page

## 1. Problem

The Provider settings page already lets the left Provider navigation and the right details scroll independently, but macOS may hide system scrollbars by default. When the fixed-height container happens to cut off exactly at a full-row boundary, users easily assume there is no more content below.

This Todo does not change the scroll areas, container heights, Provider/Model ordering or config saving; it only adds a conditional scroll-edge affordance.

## 2. Interaction

```text
No overflow
└─ show no hint

At the top with content below
└─ show only the bottom fade

In the middle
├─ show the top fade
└─ show the bottom fade

At the bottom
└─ show only the top fade
```

- The left and right columns measure and update separately, sharing no scroll state;
- system scrollbar behavior is kept, not forced to stay visible, with no added text or arrows;
- the fade layer takes no pointer events and does not block model actions, dragging or Provider selection;
- semantic Card colors are used, consistent across Zai Light / Zai Dark;
- re-measure after content changes, container resizes and window resizes;
- scroll listening uses a passive listener and avoids duplicate React renders from an unchanged edge state.

## 3. Verification

- Pure functions cover no-overflow, top, middle, bottom and a 1px tolerance;
- component tests cover the `top/bottom` hint state after scrolling;
- layout tests prove Provider navigation and details use the same component;
- regress Provider/Model dragging, independent left/right scrolling, the details feedback banner and the narrow-screen layout;
- run targeted UI tests, typecheck, lint, format check and `git diff --check`.

## 4. Implementation result

- Added `ScrollEdgeShadowViewport`, with both columns reusing the same edge measurement and semantic-color fades;
- listens to the current viewport's passive scroll and uses `ResizeObserver` to watch viewport/content size changes;
- an unchanged `top/bottom` state keeps the original object, avoiding meaningless React renders during scrolling;
- the fade layer uses `pointer-events-none`, and the details feedback banner stays on a higher layer;
- 322 Provider settings related tests, repo-wide typecheck and lint pass; lint keeps only the warnings from before this round.
