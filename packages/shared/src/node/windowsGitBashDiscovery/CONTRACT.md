# Windows Git Bash discovery

This module only reads a bounded set of install clues on the machine it runs on and returns the first usable Git Bash path. The settings page and the CLI consume the same algorithm; the module saves no settings or session state.

- The original priority of fixed directories and PATH is kept; new sources are read only when those miss.
- A Git on PATH with no matching Bash moves on to later candidates; Scoop shims only provide root-directory clues and are not executed as proxies.
- New roots are validated against the Git for Windows layout, returning \`bin\\bash.exe\`, never executing window launchers or other distros' Bash.
- Layout validation is not trust validation. Global Scoop and the system drive \`tools\\git\` are not default candidates without a clue; they are probed only when an install variable, user config, PATH, or install record explicitly points there, and a missing or dead clue does not restore that fallback. The current user's default Scoop directory is kept.
- Files, config, and registry are read async; only definite install keys and known relative paths are queried, with no directory recursion, program execution probes, or persistent cache.
- A failed install-clue read can be recovered by the next source; when no valid candidate exists it returns undefined, not deciding CMD or user-choice semantics for the caller.
- Tests inject file checks and install-record reads, so the host's real installs do not affect results. Non-Windows returns undefined and does none of this IO.

Full discovery order and coverage boundaries: [Shell spec](../../../../../docs/runtime-tools/bash-effective-shell-snapshot.md#解析规则).
