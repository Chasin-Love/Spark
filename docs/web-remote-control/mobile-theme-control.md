# Mobile Remote Control Theme Control

Mobile remote control theming is handled in two parts:

1. QR code links no longer append a `theme` query parameter, so the desktop theme no longer couples to the mobile first-entry chain.
2. When the mobile `/remote` page first opens, if the local browser has no `localStorage["zcode-theme"]`, the default `zai-dark` is the initial theme; afterwards only the mobile local preference is used.

This keeps the two ends independent afterwards: switching theme on mobile only changes the mobile browser's local storage, and on desktop only the desktop renderer's local storage.

The mobile task home shares the project sidebar with desktop; the theme entry is in the theme submenu of the sidebar bottom settings menu; the chat page top bar renders `WebRemoteControlThemeMenu` on the right. Both use the same option set: only `system`, `zai-dark` and `zai-light` are exposed, with `zai-dark` / `zai-light` shown as Dark Theme / Light Theme.

## Browser Surface Sync

Mobile remote control runs in a normal browser page, so a theme switch cannot only change the React subtree. The Web entry must sync the same resolved theme to these browser-level surfaces:

- `html`, `body` and `#root` use the current theme's `--color-background`; they must not inherit the transparent root background Electron vibrancy needs.
- `color-scheme` declares the light/dark scheme the page uses, so native controls and browser default surfaces use a consistent scheme.
- `meta[name="theme-color"]` uses the current theme's page background color, letting supporting browsers color their own chrome.

This sync is a browser capability boundary; it does not branch on Safari, Chrome, Firefox or specific OS versions. First load is done by `index.html` from the mobile local preference before the business bundle runs; runtime switches and `system`-mode OS theme changes keep being applied by the shared `applyTheme()` with the same resolved theme. Desktop Electron does not opt in to browser surfaces and keeps the transparent root background and native window vibrancy.

```text
localStorage / system preference
              |
              v
       resolved light/dark
              |
      +-------+-------------------+
      |                           |
      v                           v
React theme classes       browser theme surface (Web only)
dark / theme-zai-*        root background + color-scheme + theme-color
```
