# Plugin UI first-frame theme

## Background

Plugin UIs (MCP apps, extension views) run in sandboxed iframes; the theme is delivered through `hostContext.theme` after the handshake,
and the plugin writes `document.documentElement.dataset.theme` per the [UI_PLUGIN.md](../../UI_PLUGIN.md) convention.

## Problem (fixed)

Opening an app plugin panel (PDF, slides, etc.) under the dark theme flashes white:

- Plugin styles default to light and switch to dark only under `:root[data-theme="dark"]`.
- Before the handshake completes the document has no `data-theme`, so painting in that window follows light.
- Only after the handshake does the plugin write `data-theme="dark"` and the picture turns dark again.

Under the light theme the default matches the target, so no flash appears.

## Rules

- When main delivers a plugin document, it presets `data-theme="light" | "dark"` on the `<html>` tag, using the currently effective app theme
  (the app theme is already synced to `nativeTheme`; when following the system, that is the system appearance).
- Only the attribute is preset: no `color-scheme`, no style injection. Plugins that do not style by `data-theme` behave as before.
- Only the root `<html>` tag at the document start counts: before it only a BOM, whitespace, comments and a doctype are allowed.
  `<html` text appearing inside comments or script strings does not count. Detection runs on the plugin's original document before the `window.zcode` alias script is injected, and documents without a `<head>`
  are covered the same way.
- The document comes from a third-party plugin and is processed synchronously in main, so recognizing the leading region and the root tag must take linear time; no regex with
  backtracking ambiguity is allowed.
- If the root tag already carries `data-theme`, or the document does not start with an `<html>` tag (fragment HTML), nothing changes.
- Gen UI documents are themed by their own runtime and are outside this rule.
- After the handshake the theme still follows `hostContext.theme`; in-app theme switches are handled by the plugin responding to `onhostcontextchanged`.

## Known boundaries

- A plugin that wrote `[data-theme="dark"]` styles but never hooked `hostContext.theme` / `onhostcontextchanged` used to stay
  light; it now follows the app theme at open time, and an in-app theme switch needs a reopen to update.
- The app theme syncs to `nativeTheme` only after entering the main UI. Documents delivered before that are preset from the system appearance; if the app theme and the system
  appearance disagree the first frame may be wrong, corrected by the plugin after the handshake, same as before the fix.

## What this means for plugin authors

Styling by `data-theme` gives the correct theme on the first frame, with no waiting for the handshake and no guessing the initial theme.

## Acceptance scenarios

1. Set the app theme to dark, open the side panel, and click the app plugin "PDF".
2. Between the click and the panel content appearing, the panel area never shows a light frame.
3. Repeat the steps with the app theme set to light; the panel area never shows a dark frame.
