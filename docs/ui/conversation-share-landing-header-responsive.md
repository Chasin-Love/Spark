# Share landing page top Header responsive layout

## Goals

When the share landing page's browser width is adjusted between narrow and wide, `Forge`, the share title and the 「去 Spark 继续」 button move along the same continuous track. The top bar height, the title's single-line ellipsis and button usability stay stable through the transition, never jumping when switching between narrow and wide layouts.

## Layout contract

The top bar uses a fixed-height full-width shell. Brand, title and the continue button stay mounted at all times, positioned by the same set of geometry variables:

```text
narrow p=0               transition p∈(0,1)             wide p=1
content bar inline       brand/buttons move outward     brand/buttons hug the viewport edges
```

`p` is computed from the real measured available width, not a single CSS breakpoint. Each side judges its own safe space: when the left gutter can hold `Forge`, margins and the safety gap, the brand stays anchored at the viewport's left edge; only when the left gutter falls short does the brand slide back along the track toward the content bar. The right CTA uses the same independent rule. The title's left boundary interpolates between the brand's right safety gap and the body content bar's left edge; its right boundary is the smaller of the body content bar's right edge and the button's left safety gap.

The title always shows on one line with native ellipsis. Resizing only changes the title's available width, never the Header height, and never remounts or unmounts brand, title or the continue button via `display: none`.

## Extremely narrow window protection

Across the narrow-screen range the screenshots cover, the continue button keeps its full copy and click area. Only when the actual width drops below the button's minimum safe width does it enter the compact button state; the compact state keeps the accessible name and click area, achieved by copy shrinkage, never yanking the button out of the layout.

## Theme switch contract

The Header's right side keeps an icon theme button before 「去 Spark 继续」; a read-only share without a continue button still shows the theme button. The button shows a sun or moon icon per the currently resolved theme, explaining the next action through `aria-label` and `title`.

- The share entry reads `forge-theme` first, defaulting to `zai-light` with no saved preference; `system` keeps resolving per the system preference.
- Clicking the theme button switches the current resolved theme to an explicit `zai-light` or `zai-dark`, syncing the root theme class, the browser theme metadata and the persisted `forge-theme` value.
- The continue button uses only `bg-primary text-primary-foreground`: black on white in the light theme, white on black in the dark theme.
- The theme button and the continue button both join the right-side geometry measurement, never squeezing the title or getting hidden on narrow screens.

## Implementation constraints

- `ResizeObserver` only updates continuous geometry values or CSS custom properties, never switching a discrete layout enum on every width change.
- During transitions, positions are driven by transforms or CSS variables, so the brand and CTA never rejoin flex layout and jostle the title.
- The Header uses `text-ui-*`, semantic colors and the existing rail spacing; no arbitrary font sizes or hardcoded colors.
- The Chinese and English CTAs each join measurement at their actual intrinsic width.
- When a read-only share has no continue button, the right track stays empty, but the brand and title still use the same geometry computation.
- This change belongs only to the Web share landing page presentation layer, never changing the share protocol, deep links, Desktop continuous, phone `/remote` or remote workspace behavior.

## Acceptance

- No horizontal overflow at 320px, 768px, 1280px, 1920px or 2560px.
- Dragging the window continuously narrow-to-wide and wide-to-narrow, the brand's and CTA's x-coordinates change monotonically; they hold their outer anchors while their side still has room, sliding back toward the content bar only after space runs out.
- The Header height and vertical center stay stable; the title never covers the CTA and the CTA never covers the title.
- Chinese, English, long titles, short titles, read-only shares, importable shares, light and dark themes all pass.
- With no theme preference it opens light; clicking the theme button switches the page, Markdown content and button styles in sync, and the choice survives a refresh.
- Under `prefers-reduced-motion` no extra easing is added, but geometry positions still update continuously.
