# New Task Empty State Logo

## Background

The New Task empty state title is the first-screen prompt when a user enters a project and starts creating a task; it needs Spark branding added without hurting text readability or layout stability.

## Approach

- Add a decorative Spark SVG logo behind the `ChatViewEmptyState` text.
- The logo keeps its original `400x320px` ratio; on mobile it shrinks adaptively through `min(72vw, 25rem)` to avoid horizontal overflow.
- The logo stroke uses `currentColor`, inheriting the outer container's `foreground-subtlest` semantic color with `opacity-70` on top, one level below body `foreground`, adapting to light and dark themes automatically.
- The logo's outer container fixes the `400:320` ratio and sets the standard CSS mask and `-webkit-mask-image` through Tailwind arbitrary properties, fading from the top to fully transparent at `70%` height; this fits the Electron/Chromium rendering path and avoids putting the mask directly on the SVG element.
- The logo shifts up `-mt-10` relative to the title center, so the decoration mostly stays behind and above the title, reducing the bottom fade-out area's visual interference with the input area.
- The logo uses `aria-hidden` and `pointer-events-none`: it is not read by accessibility tools and does not intercept input.
- The text sits above the logo at a higher layer, using a `text-3xl` serif font to strengthen the empty state's brand feel, with the existing internationalized copy and layout unchanged.
