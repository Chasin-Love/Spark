# Remote Project Connection Details

The SSH-specific tooltip is replaced by unified remote project details; the current contract is in [flat project navigation · RDUX-12](../remote/project-first-remote-navigation-spec.md#21a-侧栏详情与设备菜单rdux-12). SSH, WSL, Docker and Direct Server share one display model.

- Clicking a device tag opens the actionable details at once; hovering 400ms opens the same overlay. Anchored at the right of the full project row; Escape, outside click or moving off an unpinned detail closes it; closing the menu leaves no residual hint.
- Details show project name, device name, connection description, full remote path, status and reason; never passwords, private key paths, passphrases or URL tokens. The session header name and path match these.
- Connect keeps the original project directory intent; disconnect acts on the device; edit reuses the connection edit form; manage enters settings and scrolls and focuses the target device card in one go.
- The display name takes no part in ordering, dedup or workspace identity; the overlay is UI-only and does not change the task, snapshot, queue, owner or desktop continuous / mobile replayable chains.
