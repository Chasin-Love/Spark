# Settings page narrow-screen Web layout

## Background

Phone remote control (`/remote`) and phone browsers are about 375-430px wide. The settings page's original layout was designed for desktop:

- Under `max-lg` the left nav collapses to a 68px icon rail, permanently eating content width.
- The `SettingsRow` default layout is fixed at "text column + 192px control column", leaving the text column about 60px, squeezing titles and descriptions to 2-3 characters per line.
- The model settings provider title row is pinned at `h-8`, and the connection dropdown after wrapping covers the card below (also in narrow desktop windows); the page header action group gets pushed out of line by the description.
- The usage stats trend chart forces every date tick, so 7 dates overlap at phone width and in narrow desktop windows.

## Effective scope: `compact-web`

Narrow-screen styles uniformly hang on the `compact-web` variant in `packages/ui/src/styles.css`, with both conditions met:

1. Viewport width `< 40rem` (640px).
2. The root node lacks `platform-mac-desktop` / `platform-windows-desktop` / `platform-linux-desktop` (set when the desktop renderer starts).

The desktop minimum window width is 480px, so using only `max-sm` would change the narrow desktop window layout; the platform condition is required.
Desktop at any width and wide Web (>= 640px) layouts stay unchanged (except the "all-platform fixes" below).

`compact-web` is used only in CSS; never copy its criteria into JS. JS layout parameters that need to vary with width should instead let the component adapt to its actual size.

## Behavior (`compact-web` only)

| Area                                              | Behavior                                                                                                                                                                      |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Settings nav (`SettingsPage`)                     | The page becomes two rows: on top a horizontally scrollable nav bar with a back button on the left followed by "icon + text" section buttons, groups separated by vertical bars; the content below fills the width. When switching sections, if the nav bar overflows horizontally, scroll the current section into view |
| Settings row (`SettingsRow` default layout)       | Wrapping flex: the text column is at least 10rem and preferentially fills the remaining space; switches and short buttons sit at the right of the same row when they fit, while dropdowns and long buttons wrap below the text, right-aligned, never wider than the card. The `wide` layout keeps the original `sm` single-column stack |
| Resource header action group (`SettingsResourceHeaderActions`) | Stays on one row uncompressed, the description text wrapping on the left |

Display only; controls, order and interactions are unchanged.

## All-platform fixes

The two spots below also break in narrow desktop windows (about 480-600px) for platform-independent reasons, so they do not hang on `compact-web` and take effect on every platform and width:

| Area                                             | Behavior                                                                                                                                 |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Model settings provider title row (`ProviderFamilyHeader`) | Minimum height 32px, growing with content when it wraps, so the connection dropdown never covers the card below; still 32px when unwrapped |
| Usage stats trend chart X axis                   | recharts skips overlapping ticks based on the actual plot width, keeping the first and last dates (see the [usage stats spec](ui/settings-usage-stats.md)); the wide 30-day view can show more ticks |

## Acceptance

- Open the settings page on a 390px viewport Web: the top nav scrolls horizontally; the titles and descriptions of 「常规」「外观」「浏览器控制」 wrap at normal line width; the model settings connection dropdown never overlaps the card below; the usage stats trend chart dates never overlap.
- A 480px viewport with `platform-mac-desktop` on the root node (simulating the desktop minimum window): still the left 68px icon rail and "text column + 192px control column"; the model settings connection dropdown never overlaps the card below; trend chart dates never overlap.
- 1280px wide Web: the layout matches the pre-change state except the tick count of the trend chart's 30-day view.
- Check both light and dark themes.
