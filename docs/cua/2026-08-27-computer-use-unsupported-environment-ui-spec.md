# Computer Use settings and plugin list hints for unsupported environments

## Background

Computer Use relies on the desktop's local Helper to access the current machine's screen and input devices. SSH, WSL, Docker, remote Server and Linux desktop currently have no usable CUA Helper. The settings page used to hide the whole block with `return null`, leaving the remote settings page blank; the plugins page only reads the target environment's runtime plugin directory, so with no CUA in the remote directory the user saw no capability entry either.

## Goals

- When opening settings on a remote workspace or Linux desktop, show the Computer Use settings entry with a clear "unsupported in the current environment" explanation, never a blank page again.
- When opening the plugin list in the same target environment, show CUA's read-only placeholder item and the unavailability reason.
- Never send CUA enable, disable, install, uninstall or update requests to SSH, WSL, Docker, Server or Linux targets.
- Keep the existing macOS/Windows local switches, the macOS permission flow and the phone Web remote-control behavior unchanged.

## Capability boundary

```text
Target environment                Computer Use
Local macOS                       supported: switch + macOS permissions
Local Windows                     supported: switch
Local Linux                       unsupported: hint only, no action controls
Remote SSH / WSL / Docker / Server unsupported: hint only, no action controls
Phone Web remote control          follows the Web capability rollout, never starts the local CUA Helper
```

## UI behavior

1. The settings page is still gated by the rollout switch on whether to show the Computer Use nav item. With the rollout on, Linux desktop shows the entry too.
2. The settings page in an unsupported environment shows an info card explaining that Computer Use does not yet support SSH, Linux and other current environments; the plugin master switch, the input-box entry switch and permission actions are hidden.
3. The plugin list adds a read-only "电脑控制" row in the user scope, showing the "当前环境不可用" badge and the reason; the row does not count toward installed/built-in totals, opens no details, and shows no enable/disable, update or uninstall actions.
4. Plugin search matches that hint row by "电脑控制", "Computer Use", "zcode-cua" and "cua".

## Data and implementation constraints

- Use one unified UI capability check to distinguish local macOS, Windows, Linux and remote targets; remote identity keeps going through `workspaceIdentity` / `remoteTarget`.
- The CUA placeholder item is a UI projection: it never fabricates remote plugin runtime data and never changes the plugin protocol or remote Host capabilities.
- This change only adjusts the settings and plugin list display; it never changes the desktop `continuous` or phone `replayable` real-time pipelines.

## 验收

- The settings pages of remote SSH, WSL, Docker, Server and local Linux never go blank, and the unsupported explanation is visible.
- The plugin lists of those environments can search out and show the read-only "电脑控制" row, and clicking/toggling never triggers a plugin management write.
- Existing macOS/Windows local unit tests keep passing; new capability matrix, Linux entry and unsupported-hint tests added.
