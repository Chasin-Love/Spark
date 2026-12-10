# Spark Sites panel

The Sites panel is the UI plugin (MCP Apps) bundled with the official plugin `forge-site`, used to view sites, deployment records, stage logs, access statistics and usage, and to rename and delete sites (changing the domain prefix goes only through the CLI `prefix`, executed by the Agent; the panel provides no entry for it). Deployment itself is still done by the Agent through Skill + CLI (for CLI auth see [Official plugin command auth](../coding-plan/forge-official-plugin-command-auth-spec.md)); the panel does not start deployments.

The host adds no Sites-specific code for the panel and does not change the shared protocol: the panel uses only existing MCP Apps capabilities, and changes are limited to the plugin directory, the official plugin's packaging registration and server-side configuration.

## Structure

```text
面板页面 ──readServerResource / callServerTool──▶ 插件 MCP server ──HTTPS + 官方身份头──▶ forge-server /api/v1/sites/*
```

| Part | Location | Notes |
| ---------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| MCP server | `apps/spark-cli/packages/forge-site-plugin/src/server` → `dist/server.mjs` | stdio, configured with `auth: {type: "forge_official", provider: "jwt_token"}` |
| Panel page | `src/ui` → `dist/ui/panel.html` | resource `ui://forge-site/panel.html`, official `@modelcontextprotocol/ext-apps` + React, lucide-react, with the script inlined into the page; visuals follow the Sites panel prototype |
| Manifest | `.forge-plugin/plugin.json` | `mcpServers.sites`; `ui.surfaces: [{id: "sites", server: "sites", resourceUri: "ui://forge-site/panel.html", availability: "session"}]` |
| Build | `scripts/build.mjs` (esbuild) | does not reuse office-runtime's build script, only reuses its `licenses.mjs` that collects third-party licenses |
| Registration | `official-plugin-definitions.ts` and three packaging manifests | `componentTypes: ["ui"]`, `requiredSeedPaths` carries the two dist artifacts; registered in the runtime builds of the desktop package, SEA and dev, done the same way as documents |

- **Not visible to the model**: all tools declare `_meta.ui.visibility: ["app"]` and do not enter the model's tool list; the model has no tool to read MCP resources; the server returns no `instructions`.
- **Identity**: the host attaches `{ok: true, headers}` or `{ok: false, reason}` in `_meta["com.forge/official-mcp-auth"]` of every message sent to the server, on both `resources/read` and `tools/call`. The server uses it to request forge-server, without caching, persisting or logging it; with no identity header it sends no request. The request origin uses `resolveRuntimeForgeEndpointOrigin(process.env)`, the same convention the host uses to validate official MCP targets; `X-Forge-App-Version` takes the `SPARK_APP_VERSION` injected by the desktop; the network egress reads the proxy variables given by the host through `http.setGlobalProxyFromEnv()`.
- **Plan**: the MCP path does not support "plan optional". A user with no Coding Plan connection gets an identity header containing only the Spark JWT and can use it normally; when the selected Coding Plan connection has expired or has the wrong type, it gets `official_auth_plan_required` and the panel shows the matching status page. The CLI uses the plan-optional mode of the command endpoint and is unaffected.

## Resources and tools

Reads are resources. When the host handles the page's resource reads it only checks ownership and does not go through tool approval, so polling does not pop up approvals. The URI starts with the plugin name, and the path is consistent with REST:

| Resource URI | REST |
| --------------------------------------------------------------------- | -------------------------------------------------------- |
| `forge-site://usage`                                                  | `GET /api/v1/sites/usage`                                |
| `forge-site://plans`                                                  | `GET /api/v1/sites/plans`                                |
| `forge-site://sites?cursor=`                                          | `GET /api/v1/sites`                                      |
| `forge-site://sites/{siteId}`                                         | `GET /api/v1/sites/{siteId}`                             |
| `forge-site://sites/{siteId}/cover`                                   | `GET /api/v1/sites/{siteId}/cover`                       |
| `forge-site://sites/{siteId}/analytics?range=`                        | `GET /api/v1/sites/{siteId}/analytics`                   |
| `forge-site://sites/analytics/pv24h?siteIds=`                         | `GET /api/v1/sites/analytics/pv24h`                      |
| `forge-site://sites/{siteId}/deployments?cursor=`                     | `GET /api/v1/sites/{siteId}/deployments`                 |
| `forge-site://sites/{siteId}/deployments/{deploymentId}`              | `GET …/deployments/{deploymentId}`                       |
| `forge-site://sites/{siteId}/deployments/{deploymentId}/logs?offset=` | `GET …/deployments/{deploymentId}/logs`                  |
| `forge-site://commands` | Read the frontmatter and usage of the plugin's `commands/*.md` to generate menu items |

Resource content is `application/json`, and `data` is taken verbatim from the `data` of the forge-server response; on failure it returns `{error: {code, reason, logid}}`, where `code` is forge-server's error code and `reason` is why no business response was obtained: the host's identity failure reason is passed through as is, plus `unauthenticated` (HTTP 401, no retry), `network` and `bad_response`. The resource URI lets through only the paths and query parameters in the table above (`cursor`, `limit`, `offset`) and rejects everything else (`range` can only be `24h` / `7d` / `30d`, and `siteIds` takes at most 20 site IDs). When a delete succeeds the server omits `data`, and the server uniformly returns `data: null`.

Writes are tools, all triggered by a user click:

| Tool | Parameters | REST |
| ---------------- | ------------------ | ---------------------------------------------- |
| `rename_site`    | `{siteId, name}`   | `PATCH /api/v1/sites/{siteId}` `{name}`        |
| `set_site_badge` | `{siteId, hidden}` | `PATCH /api/v1/sites/{siteId}` `{badgeHidden}` |
| `delete_site`    | `{siteId}`         | `DELETE /api/v1/sites/{siteId}`                |

Tool calls from the page go through the host's existing approval chain: an approval pops up every time, and after the user picks "Always allow" (总是允许) it no longer does. Delete is marked `destructiveHint`; in "Full access" (完全访问) mode the host pops no approval, so the page confirms again itself: deleting requires typing the site name to confirm. Taking offline, putting back online and deploying are not executed directly in the panel; they are handed to the Agent through menu prompts.

## Opening and lifecycle

- The panel can only be opened manually, and the details do not open automatically after a deploy. There are two entries: the built-in entry "Deploy" (部署) under the sidebar "Open tab" (打开标签页) (the host hard-codes the plugin `forge-site@spark-plugins-official`, placed before "Assistant chat" (辅助对话), see `animatedSidePanePanelModel.ts`; no `uiPluginRecommendations` config is needed, and configuring it would make it appear twice under "App plugins" (应用插件)); and "Open UI" (打开 UI) in the plugin marketplace. Draft sessions and remote workspaces have no entry. The Chinese UI name is "部署" and the English one is "Sites".
- Available only in local workspaces of Spark Desktop. When opened from remote workspaces (SSH / WSL / Docker), Web and phone, the host says it is not supported; these scenarios use only CLI deployment.
- Panel instances are isolated per workspace / session. The current page and the selected site are saved through `ui/set-widget-state`, restored after switching sessions, and return to the list after an app restart.
- Theme and language read `hostContext.theme` and `hostContext.locale`; on change only a redraw happens, with no data re-request.
- Styles use only the MCP Apps standard variables the host sends (`hostContext.styles.variables`) and do not read host-private tokens; narrow/wide layout uses container queries (title and actions side by side from 520px, three usage columns from 600px).

## Pages

| Page | Content |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Site list | Site cards: cover thumbnail (shown only in the list, hidden below 340px wide), name, domain (shows "尚未发布" (not published yet) if unpublished), status · relative time, last 24 hours PV (hidden below 420px wide, shows "—" if not obtained), a visit button; search by name and domain; a usage summary line at the bottom, click to enter "Usage and limits" (用量与限制); a split "New deployment" (新建部署) button at the top right |
| Site details | Breadcrumb, name and rename (dialog), status · publish time, a split "Redeploy" (重新部署) button and "Visit site" (访问站点); a banner on failure or review takedown; tabs "Overview / Deployment records / Statistics" (概览 / 部署记录 / 数据统计) |
| Overview | Current live deployment (domain and copy, publish time), access data (last 24 hours PV, last 7 days PV and visitors, "See more" (查看更多) goes to Statistics), the latest deployment, settings (badge switch; when it cannot be removed, the plan and an upgrade hint are shown), danger zone (delete site) |
| Deployment records | One card per deployment: the title is the start time, below it the status and artifact package size; the `isCurrent` one is marked "当前线上版本" (current live version); the deployment ID is not shown |
| Single deployment | Opened under the "Deployment records" tab: the title is the start time, the info grid is status, artifact package, completion time, with no deployment ID; four stage bars; logs are appended incrementally by `offset`, follow the bottom, pause when the user scrolls up and show "回到最新" (back to latest); copying all logs is supported |
| Statistics | Range "Last 24 hours / Last 7 days / Last 30 days" (近 24 小时 / 近 7 天 / 近 30 天) (default 7 days), "Data updated x minutes ago" (数据更新于 x 分钟前); page views PV, unique visitors UV, average visit duration, bounce rate; PV / UV trend (same vertical axis, hover shows each bucket); the PV and share of top pages, visit sources (an empty source shows "直接访问 / 未知" (direct visit / unknown)), devices (pc / mobile / tablet mapped to copy) and regions; when there are no visits it shows "暂无访问数据" (no visit data yet); with `partial` it prompts that the data is incomplete |
| Delete site | Dialog: states that the address returns 404 at once, cannot be recovered, and this month's usage is not refunded; deletion is allowed only after typing the site name. After success it returns to the list and shows a notice |
| Usage and limits | Three cards for traffic, storage and requests: used / quota and a progress bar; plan tier; when over quota it lists the reasons; the stats period and "数据可能有延迟" (data may be delayed) (no specific number of minutes is written) |

Status display:

- `pending`: "尚未上线" (not live yet); when a deployment is in progress it shows the deployment progress.
- `online`: "在线" (online). When the latest deployment failed and there is a live version, it shows both "站点仍在线" (site still online) and "本次部署失败" (this deployment failed).
- `offline`: "已下线" (offline); with `offlineReason: review_rejected` it shows "内容未通过审核，修改后重新部署" (content failed review, modify and redeploy), and provides no put-back-online prompt.
- The badge switch reads `Usage.badgeRemovable`: when false the switch is disabled with a hint that it can be turned off after upgrading the plan; `badgeVisible` indicates what visitors currently see.

Not done: live page preview, local build logs, rollback.

## Menu

Menu items come from `forge-site://commands`, and prompts are not stored separately in the page. A click copies to the clipboard and shows "已复制，粘贴到输入框发送" (copied, paste into the input box to send); it does not fill the input box and does not send automatically. The panel resource declares `clipboardWrite: {}` in `_meta.ui.permissions`.

| Location | Menu items |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List "New deployment" | `/site-deploy`; the other commands (status, logs, take offline, put back online, usage) carry no site |
| Site overview | Redeploy, status, take offline or put back online (pick one by current state), access statistics carry the site ID, such as `/site-status <siteId>`; logs carry the latest deployment ID (`/site-logs <deploymentId>`); usage takes no parameters |

## External links

"Visit site" (访问站点) uses `openLink`, and on the desktop opens in an in-app browser tab; the overview also has "Copy link" (复制链接).

Phase one: the panel provides no plan upgrade redirect: over-quota and badge limits only prompt the user in text to upgrade the plan, and the benefits after upgrading follow the Usage next returned by the server.

## Polling

Status relies only on the server; CLI output is not parsed, and no timeout is used to infer status.

- List and overview: read every 3 seconds when a deployment is in `preparing` / `uploading` / `publishing` / `verifying`, otherwise every 30 seconds; the error bar and status pages have "Retry" (重试).
- Single deployment: while unfinished, read logs every 2 seconds by `nextOffset`, and stop after `done`.
- Usage: read once on entering the page, no polling. The plan quota and benefits table reads `forge-site://plans` at the same time; tiers and values are all sent by the server and shown in the returned order, not hard-coded in the panel; a read failure prompts only at the table position with a retry and does not affect the usage above.
- Cover: when the site's `hasCover` is true, read once by the current live deployment ID, convert to a data URL and cache it in the page (the host CSP lets through only `img-src data:`); re-read only when the deployment ID changes. With no cover (screenshot not ready yet, screenshot failed, review rejected) a placeholder icon is shown.
- Last 24 hours PV: for every page the list loads, the sites not yet read are read once in batches of at most 20; the overview reads the current site. A failure is recorded as "—", with no error and no retry; a manual refresh re-reads (the server caches for 10 minutes).
- Access statistics: read once on entering Statistics or switching the range, and a range that already has a result is not re-read; when `computing` is returned, read again every 3 seconds, at most 20 times (about 1 minute), after which, like 3613, an in-place "稍后重试" (retry later) prompt appears in the statistics area, with no global error bar. The overview reads only the last 7 days.
- When a resource read fails, the already shown data is kept, an error bar is shown at the top, and retrying continues the next round.

## Errors and states

| Source | Panel behavior |
| ------------------------------------------------ | ----------------------------------------------------------------------------- |
| Identity `official_auth_unavailable` / HTTP 401 | Not-logged-in status page, see below |
| `official_mcp_origin_untrusted` / `bad_response` | Same as a network error |
| Identity `official_auth_plan_required` | Status page "Coding Plan 已失效，续费或在设置里断开后可用；部署仍可让 Agent 完成" (Coding Plan has expired; usable after renewing or disconnecting in settings; deployment can still be done by the Agent) |
| 3101 | Status page "登录已过期，请重新登录 Spark" (login expired, please log in to Spark again) |
| 3609 | Status page "插件版本过旧，请升级 Spark" (plugin version too old, please upgrade Spark) |
| 3601 / 3602 | "站点或部署不存在" (site or deployment does not exist), return to the list and refresh |
| 3605 / Usage `canDeploy: false` | The usage page and the list bottom turn red, list the over-quota reasons, and prompt in text that it recovers after upgrading the plan (no redirect) |
| 3608 | The badge switch rolls back, with a hint that the current plan cannot hide the badge |
| 3611 | Below the rename input: "名称未通过内容审核" (name failed content review), input kept |
| 3612 | Same as `offlineReason: review_rejected` |
| 3001 | A hint on rename that the name is invalid (length 1–100) |
| 3610 | The delete dialog says "有进行中的部署，结束后再删除" (a deployment is in progress, delete after it ends) |
| 3613 | The statistics area says "统计暂时加载失败，请稍后重试" (statistics temporarily failed to load, please retry later) |
| 3002 / 2001 / 2005 / 2007 / network error | Top error bar "暂时无法连接 Sites 服务" (cannot connect to the Sites service for now), with a retry |

User-visible copy is generated only from `code` and `reason`, and the server `msg` is not shown; `logid` goes in the error bar's details to ease troubleshooting.

Not logged in is the user's first entry into the panel, so the status page does more than report an error and also introduces the capability: it uses the list empty state's `Globe` icon (not a warning icon), the title "登录后即可使用 Spark Site" (log in to use Spark Site), below it a paragraph on what deployment does, then a line stating deployment is limited to logged-in users, please log in first. The panel cannot start a login (the host adds no Sites-specific code for the panel), so it only guides the user to log in outside the panel, and the action is still "Retry" (重试). The other three status pages (`relogin` / `plan` / `appVersion`) keep a single-line hint: the user has already used this capability and needs no introduction.

## Copy and i18n

The copy ships with the page, supports `zh-CN` and `en`, is chosen by `hostContext.locale`, and other languages fall back to `en`. Keys are grouped by page:

| Prefix | Content |
| -------------------- | ---------------------------------------------- |
| `sites.list.*` | List empty state, search, new deployment |
| `sites.site.*` | Site details, overview fields, rename, badge, banners |
| `sites.analytics.*` | Statistics ranges, metrics, distributions, empty and failure states |
| `sites.delete.*` | Delete site dialog |
| `sites.deployment.*` | Deployment records and single deployment, log actions |
| `sites.stage.*` | The four stage names |
| `sites.usage.*` | Usage metrics, plan quota and benefits table, delay note, upgrade hint |
| `sites.menu.*` | Menu item names, the "已复制" (copied) hint |
| `sites.status.*` | Site and deployment status |
| `sites.error.*` | The errors and status pages in the table above |
| `sites.login.*` | The not-logged-in status page's title, capability intro and login note |

## Verification

- Plugin side: unit tests for the server's resources, tools and error mapping; page tests follow documents' `test:pages`, covering handshake, theme, language and cancel.
- Desktop: for E2E scenarios see [Sites E2E cases](sites-e2e-case-catalog.md).
- Visual: dark/light themes, Chinese/English and a narrow sidebar all need checking; for the spec see `DESIGN.md`.
