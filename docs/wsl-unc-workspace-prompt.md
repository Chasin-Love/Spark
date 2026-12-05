# WSL UNC workspace open prompt

## Background

Windows users can open WSL UNC paths like `\\wsl.localhost\Ubuntu\home\...` or `\\wsl$\Ubuntu\home\...` directly from the system directory picker. The path is accessible to the Windows file API, but if opened as a local workspace, Agent / Bash / terminal run in the Windows host environment instead of the WSL Linux environment.

This causes these problems:

- Commands need to enter WSL indirectly through PowerShell / Git Bash / `wsl.exe` over and over, prone to quoting and path escaping problems.
- Tools like `git`, `node`, `npm`, `live-server` resolve against the Windows PATH, not the Linux PATH inside WSL.
- PowerShell environment variable syntax differs from Bash, and users easily misuse `$FOO` / `FOO=bar command` in a Windows shell.

## Design

When the local path the user picks matches a WSL UNC prefix, Spark does not automatically switch to a remote WSL workspace. Auto-switching would change the command execution environment, config isolation keys and the remote session lifecycle, a choice that needs user confirmation.

The correct behavior is to prompt the user:

1. Recommend opening the workspace via "Remote connection -> WSL", so commands run in the WSL Linux environment.
2. After the user confirms, only raise the remote connection dialog with WSL preselected; no auto-connect, no auto path conversion.
3. When the user cancels or closes the prompt, continue opening the original UNC path as a local workspace.

## Impact

- Only affects the desktop local open-workspace entry.
- Does not change existing WSL remote workspace, SSH, Docker or Web remote-control chains.
- Does not change whether `\\wsl.localhost` paths can be opened; the user can still choose to open by path.

## Verification points

- `\\wsl.localhost\Ubuntu\home\user\repo` and `\\wsl$\Ubuntu\home\user\repo` trigger the prompt.
- Ordinary Windows paths and ordinary UNC network share paths do not trigger the prompt.
- Choosing the recommended action opens the remote connection dialog with WSL preselected.
- Choosing to continue with the path still invokes the original local workspace open flow.
