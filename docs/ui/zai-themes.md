# Zai Themes

## Goal

Add the `zai-light` and `zai-dark` brand themes, which take over the user-visible Light Theme / Dark Theme.
The default `light` / `dark` CSS variables stay as the low-level fallback, but the theme menu no longer exposes native light / dark entries.

## Implementation

- The `Theme` enum keeps `light` / `dark` as legacy preference compatibility values; persistence and application normalize them to `zai-light` / `zai-dark`.
- `resolveTheme()` groups `zai-light` into the light branch and `zai-dark` into the dark branch, keeping the title bar, code preview and mobile remote-control light/dark boundaries shared.
- `system` applies `zai-light` or `zai-dark` per the OS light/dark preference, avoiding a fallback to the default CSS theme.
- `.theme-zai-light` / `.theme-zai-dark` in `styles.css` map Zai semantic tokens onto the project's existing `--color-*` semantic variables; the component layer never depends on primitive color scales directly.
- Desktop, Web first-screen bootstrap, the process monitor page and the mobile remote-control theme menu all use the Zai theme entries, avoiding first-frame fallback or an unselectable entry.

## Token Mapping

- `bg/page` -> `--color-background`
- `bg/bg` -> `--color-card`、`--color-popover`、`--color-input`、`--color-input-focused`
- `bg/surface` -> `--color-panel`
- `bg/overlay` -> `--color-background-win-alt`, with `--color-background-alt` derived at 60% opacity
- `text/primary` -> `--color-foreground`
- `text/secondary` -> `--color-foreground-subtle`
- `text/tertiary` -> `--color-foreground-subtlest`
- `border/default` -> `--color-border`
- `interactive/bg/primary/default` -> `--color-brand`、`--color-primary`
- `border/strong` -> `--color-input-border-focused`
- `accent/blue/default` -> blue accent helper variables

Zai dark's app root foreground uses `#ffffff` per the current shell reference class, instead of the near-white `#f8f8f8` from the exported tokens.
