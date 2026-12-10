# Terminal Theme Tokens

The xterm theme in `packages/ui/src/Terminal.tsx` now uniformly reads terminal-specific tokens from `packages/ui/src/styles.css`.

Currently connected tokens:

- `--color-terminal-bg`
- `--color-terminal-fg`
- `--color-terminal-cursor`
- `--color-terminal-cursor-accent`
- `--color-terminal-selection`
- `--color-terminal-selection-inactive`
- `--color-terminal-black`
- `--color-terminal-red`
- `--color-terminal-green`
- `--color-terminal-yellow`
- `--color-terminal-blue`
- `--color-terminal-magenta`
- `--color-terminal-cyan`
- `--color-terminal-white`
- `--color-terminal-bright-black`
- `--color-terminal-bright-red`
- `--color-terminal-bright-green`
- `--color-terminal-bright-yellow`
- `--color-terminal-bright-blue`
- `--color-terminal-bright-magenta`
- `--color-terminal-bright-cyan`
- `--color-terminal-bright-white`

How to adjust:

1. Edit the corresponding tokens in the light `@theme` and dark `.dark` blocks of `packages/ui/src/styles.css`.
2. `Terminal` re-reads the tokens on theme switch and updates the xterm colors live.

Design constraints:

- Zai Light's terminal background and cursor inverse must follow `--color-background`, so a hardcoded pure-white terminal area cannot drift from the workspace background. Default body, ANSI colors and selection color are still tuned separately by terminal tokens to keep command output readable.
- The selection color prefers a low-opacity blend of the brand color, avoiding being too heavy in both light and dark themes.
- The ANSI 16 colors prefer mapping to the existing semantic color families and neutral scale, without introducing scattered standalone values.
