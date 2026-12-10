# Terminal Profile Inheritance

The Spark built-in terminal's goal is not to maintain a fixed font list, but to inherit the profile already effective in the user's system terminal as much as possible. This way, with oh-my-zsh, oh-my-posh, Nerd Font, kubectl proxies and custom Kube configs, the built-in terminal behaves closer to opening the system terminal directly.

## Current Coverage

- Runtime environment: at service startup, PATH, proxies, KUBECONFIG, locale and common toolchain variables are captured from the login shell, then merged into the environment of later Spark Agent/terminal child processes.
- Fonts: at terminal creation, fonts resolve in the order "explicit user override > system terminal config > Spark fallback font stack". System terminal configs currently cover Windows Terminal, VS Code, iTerm2, macOS Terminal, Kitty and Alacritty.
- Colors: the terminal background, default text color and cursor color are always controlled by Spark's current app theme; the system terminal profile may only supplement terminal detail colors such as the ANSI palette and selection. This way macOS inheriting an iTerm2 / Terminal profile does not bring a dark background into a light Spark UI, and a profile cursor color clashing with the current background cannot make the cursor invisible, while the user's habitual command output colors are preserved.
- Settings: the general settings page offers an "inherit system terminal profile" toggle and a "terminal font" override input; leaving the font empty returns to automatic inheritance.

## Main Modules

- `packages/services/src/runtime-tools/runtimeCommandEnv.ts`: login shell environment inheritance.
- `packages/services/src/terminal/terminalProfile.ts`: terminal font profile detection, extended internally through a detector registry for different terminal sources.
- `packages/services/src/terminal/terminalService.ts`: returns the resolved font profile when creating a PTY.
- `packages/ui/src/terminal/TerminalSession.tsx`: applies the server-returned font and restricted profile theme to xterm.

## Extending

To add WezTerm or another terminal source, add a `TerminalFontDetector` in `terminalProfile.ts`, implement `detect(env)` and register it in `TERMINAL_FONT_DETECTORS`. The main flow needs no changes.

iTerm2 and macOS Terminal are best-effort detectors: they only try to read the local plist, returning `null` on read failure, malformed format or missing fields, then move to the next detector, without affecting terminal startup.

A macOS profile detector may read `background` / `foreground` / `cursor` / `cursorAccent`, but the UI merge stage discards these fields. The reason: these fields belong to the base readability boundary of the Spark window theme and should not be overridden by a system terminal profile; otherwise a light app could show a dark terminal block, or the cursor could clash with the terminal background and become invisible, and it also matches Windows' current behavior of inheriting fonts only不一致。
