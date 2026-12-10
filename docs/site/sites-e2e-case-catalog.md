# Sites E2E Cases

The end-to-end behavior contract of Spark Sites. The CLI chain (the Agent calls `forge-site` via the Skill) and the panel chain (the plugin UI plugin, see [Sites panel](sites-panel.md)) share the same mock Sites server, and state comes only from the server.

## Scope

| Boundary   | Decision                                      | Rationale                                  |
| ---------- | --------------------------------------------- | ------------------------------------------ |
| server     | CI uses a mock server generated from `api/openapi.yaml` | no dependence on real FC, OSS or accounts  |
| panel host | the MCP Apps host in real Electron              | the panel's opening, isolation, clipboard and approvals are all executed by the host |
| remote workspace | only test CLI deployment and the panel's "not supported" hint | interactive pages only support local workspaces |
| real server | verified manually during joint debugging, not in CI | depends on two-region deployment and account plans |

## CLI Chain

### SITE-E2E-CLI-01: First Deployment

- Setup: logged in, no sites; no `.forge-site.json` in the project.
- Operation: the Agent prepares the stage per the Skill and runs `forge-site deploy`.
- Assertions: the site is created and the binding file written; output goes through preparing → uploading → publishing → verifying → success in order; exit code 0.

### SITE-E2E-CLI-02: Failed Update Keeps the Live One

- Setup: the site already has a successful deployment; the mock makes the next deployment fail at verifying.
- Assertions: the CLI exits with code 4 carrying the failed phase; `getSite`'s `currentDeployment` is unchanged.

### SITE-E2E-CLI-03: Offline and Back Online

- Assertions: after `offline` the site state is offline; after `online` it recovers to online; for a review-rejected site `online` returns 3612 with exit code 3.

### SITE-E2E-CLI-04: Over Quota

- Setup: the mock's Usage is `quotaState: exceeded`, and createDeployment returns 3605.
- Assertions: exit code 3, and the error JSON carries the over-quota reason and an upgrade hint.

### SITE-E2E-CLI-05: Not Logged In

- Assertions: the command endpoint returns 401, the CLI exits with code 2 and prompts login; no credentials in env or logs.

### SITE-E2E-CLI-06: Remote Workspace Deployment

- Setup: a Docker workspace.
- Assertions: the CLI deploys successfully through the agent-side command endpoint.

## Panel Chain

### SITE-E2E-PANEL-01: Manual Open and List

- Setup: a local workspace with an existing session.
- Operation: open the panel from the sidebar's 「打开标签页」 (Open Tab) built-in entry 「部署」 (Deploy) (placed before 「辅助对话」 (Auxiliary Conversation)).
- Assertions: the list shows the mock sites' names, domains, states and update times, with no PV column; no tool approval dialog (reads go through resources); the model's tool list has no `forge-site` tools.

### SITE-E2E-PANEL-02: Deployment Progress

- Setup: the panel is parked on a site overview; the CLI starts a deployment in the same session.
- Assertions: the panel is not auto-opened or switched; the overview shows the deployment progressing to success during polling, and a new card marked as the current live one appears in the deployment records.

### SITE-E2E-PANEL-03: Single Deployment and Logs

- Assertions: phases advance with the logs; logs append incrementally and auto-follow, pausing follow after scrolling up; a failed deployment shows the failed phase and reason, and also shows 「站点仍在线」 (site still online).

### SITE-E2E-PANEL-04: Rename and Badge

- Operation: rename in the overview, close the badge.
- Assertions: each tool call pops a host approval and takes effect with a refresh after approval; choosing 「总是允许」 (Always Allow) skips the popup on later operations; when `badgeRemovable: false` the toggle is disabled; when the mock returns 3611 the input is kept with a hint.

### SITE-E2E-PANEL-05: Menu Copy

- Operation: click the 「新建部署」 (New Deployment) menu and the overview's 「日志」 (Logs).
- Assertions: the clipboard gets `/site-deploy` and `/site-logs <latest deployment ID>` respectively; the input box content is unchanged and no message is sent.

### SITE-E2E-PANEL-06: Usage

- Assertions: the usage page shows three progress items and the latency note; when over quota it lists the reason and upgrade-plan text hint, with no upgrade jump.

### SITE-E2E-PANEL-07: Status Pages

- Assertions: not logged in, Coding Plan invalid (`official_auth_plan_required`) and 3609 each show their status page; the not-logged-in page carries a capability introduction and the 「部署仅限登录用户使用」 (deployment is only for logged-in users) note, the other two only a single-line hint; on network errors existing data is kept and an error bar shows.

### SITE-E2E-PANEL-08: Multi-session Isolation

- Operation: session A's panel is parked on a site's logs, session B's panel is opened on the list, switch back and forth.
- Assertions: both panels keep their own pages, and switching does not re-handshake.

### SITE-E2E-PANEL-09: Close and Reopen

- Operation: close the panel while a deployment is in progress, reopen it later.
- Assertions: the deployment is unaffected; after reopening it shows the server's latest state.

### SITE-E2E-PANEL-10: Remote Workspace

- Assertions: opening Sites in a remote session hints it is unsupported, and no page is created.

## Platforms

CLI and command-endpoint tests run on macOS, Windows and Linux; the panel is verified in desktop E2E under light/dark themes and Chinese/English.
