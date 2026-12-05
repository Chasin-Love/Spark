# Settings MCP list

MCP server rows present ownership scope as compact metadata beside the server name.

- User and Workspace scope use the shared `Badge` treatment from Skill rows.
- The badge uses `rounded-full`, `border-border`, `bg-surface`, and `text-ui-sm`.
- A 14px leading icon identifies the scope: `UserRound` for User and `Folder` for Workspace.
- Scope labels remain the localized `User` / `Workspace` values.
- Configured MCP rows do not display their backing configuration directory path; location data remains available to configuration and editing logic.
- Runtime status dots and server names share a layout wrapper, but the name-only element owns `text-foreground`; status colors do not inherit from the server-name text style.
- Disconnected or unknown status dots use the tertiary foreground token `text-foreground-subtlest`; connected, connecting, and error retain their semantic colors.
- Hovering a status dot shows the reason. Configured servers use localized runtime explanations and prefer the actual server error when available; plugin servers reuse their resolved status description, including disabled and authorization-required explanations.
- Status-reason tooltips use `max-w-64` so longer explanations wrap within a compact 256px width.
- Item descriptions use `text-ui-sm text-foreground-subtle` as secondary copy.
- Tool-count metadata uses `text-ui-sm` in both configured and plugin-provided MCP rows.

Plugin-provided MCP rows show plugin ownership beside the MCP server name.

- Plugin ownership is expressed by the owning group's title; rows do not repeat the Plugin badge or marketplace inline.
- Plugin names use the canonical display-name formatter, including converting slug-like names into title-cased words.
- Plugin MCPs are grouped by stable `pluginId`; same names with different ids are not merged. Plugin groups sort by normalized display name; pending items come first within a group, the rest keep declaration order.
- Runtime status is represented only by the status dot and its hover explanation; plugin MCP rows do not repeat status as a text badge. Tool count remains separate metadata.
- Plugin MCP names reuse the configured-server status dot: connected is green, connecting is a yellow spinner, errors are red, disconnected or unknown is tertiary foreground, and authorization-required is a static yellow dot. Plugin-disabled is part of this status resolution and takes precedence over stale runtime state, always rendering a static tertiary-foreground dot.

Configured and Plugin MCP share one failure presentation: the `failureKind`-internationalized summary uses the ordinary secondary text color,
and only the status dot uses red for the error state. The raw `error` is shown on demand in a Popover through a small info button after the summary;
the server request id is merged into this selectable-and-copyable detail text as a ` - <requestId>` suffix, no longer shown separately or given a second copy button. The business classification must not be reverse-parsed from the error text.
A successful connection, reconnection or workspace switch must clear old diagnostics.

### Failure Handling Suggestions and Process Diagnostics

Clicking details first shows the internationalized 「处理建议」 (Handling Suggestions), then the selectable-and-copyable 「错误详情」 (Error Details). Configured and
Plugin MCP, desktop and phone all reuse `McpFailurePresentation`, so suggestions are viewable even when an old Agent returned no error.
Suggestions are decided only by the existing `failureKind`, never inferring missing dependencies, permission, login or plan state from the error text.

- Process startup failure: check the command, working directory, script path, execute permission and dependencies on the device actually running the MCP.
  Python packages should be installed per the plugin's dependency manifest into the interpreter/virtualenv that startup command uses; a Node MCP should check Node.js and the project dependencies.
- Config/runtime unavailable: check the config and the runtime on that device; network/timeout: check the address, proxy, network and service status.
- Protocol negotiation/tool list/unexpected disconnect: check the service version, startup output and service logs; authorization, login, plan,
  server rate-limit/exception and the like keep the existing stable classifications with their corresponding next steps, adding no automatic operations.
- Suggestions for an untrusted Origin must not ask to turn off security checks or send credentials to a new address.

When a stdio connection fails, the CLI merges the transport error with the recent stderr tail into the existing `error` field. It reuses the existing
4000-character stderr limit and redaction method, stripping ANSI control sequences; no env, config content or stdout is attached.
Credentials, auth headers, URL userinfo and common sensitive parameters are redacted first. After tail truncation, the first-line fragment is dropped (bounded by `\r` or `\n`; with no newline, no stderr is emitted and only the transport error is kept: whitespace or separators may sit inside a quoted credential value, making field boundaries unrecoverable), avoiding a cut key name (like `KEN=...`) causing a redaction miss. The CLI `/mcp` list shows only the first line of `error`; the full diagnostics are viewed on the settings page. stderr is only diagnostic evidence and does not change failure classification,
connection, retry or permission logic. HTTP/SSE does not attach other processes' stderr; when an old Agent only returns `Connection closed`
the generic suggestions still show. No protocol fields or data migration are needed.

The Popover follows the existing theme and fonts: suggestions in ordinary body text, technical errors in monospace with wrapping and independent scrolling;
readable within a 390px phone viewport. Chinese/English and light/dark themes are consistent; no install, fix or run-command buttons are added.

Regression candidate MCP-DIAG-01: real stdio missing Python/Node packages, error details and suggestions for a missing command; sensitive values and
ANSI do not appear in the UI. MCP-DIAG-02: desktop/phone, Chinese/English and light/dark themes; after fixing the fixture, refreshing connects successfully,
and the old error and its details entry disappear. The CLI targeted regression covers the stderr boundary, redaction and HTTP isolation.

The official Server MCP's JSON-RPC error codes are first converted into stable settings-page classifications: `1006` shows "Not logged in; please log in to
Spark first", `3101` shows "The current account has no Coding Plan; please purchase or configure a Coding Plan first"; these two kinds of prompts no longer
show as the generic "Protocol request failed".

MCP, Skills and Commands share `SettingsResourceGroupHeader` and `SettingsResourceList`: between groups
`space-y-6`, within a group `space-y-4`, titles `h-7 text-ui-base`, counts `text-ui-sm`, lists
`rounded-xl bg-surface`, with standalone `h-px bg-border/50` between rows.

Workspace direct MCP rows offer 「信任 / 撤销信任」 (Trust / Revoke Trust), independent of the enable switch. The review dialog reuses the confirmation component,
showing the target Host's returned redacted effective declarations and source paths; authorization submits only that row's exact digest. After switching targets, the old dialog
must not submit. After trusting, only the state refreshes; a manual refresh or a later session start connects. Plugin MCP is unaffected this round.
The review declaration uses the existing `CodeBlock` to show the Host-redacted JSON, keeping indentation with syntax highlighting, monospace and copy.
The explanation and source path are separated from the code area; the code wraps by default and scrolls independently, and the confirm button stays visible on desktop and phone.
The code theme follows the app's light/dark theme; the copy button's Enter only copies, never triggering trust.

Candidate acceptance WMT-01: Desktop Settings → MCP → Current Workspace, the first refresh does not start the fixture; trusting each entry
persists but does not connect; the handshake succeeds after a manual refresh; after revoking it shows pending-trust. The case lives at
`packages/desktop/test/e2e/conversation-session/plugins/manual-review/pending/conversation-session-workspace-mcp-trust.test.ts`, not yet promoted.

WMT-02: a 390px phone Web paired through an isolated local relay trusts and revokes the same Host/workspace declaration;
directly check the same user-domain record, and save phone UI evidence. Uses a test account and local services, never touching a real account.

Workspace MCP rows show only the transport type; the command, arguments and connection address are shown in the Host-redacted review summary,
avoiding the list directly emitting credentials in URL queries or command arguments before review.
Narrow screens move the trust action to the next row, keeping reading width for the name and trust state.

The conversation input area reuses the Hooks icon popover, showing a standalone MCP icon and unread dot next to the permission control; the MCP icon uniformly uses
the same `Cable` as the settings page's 「MCP 服务器」 (MCP Servers), keeping the original size and theme foreground color, consistent on desktop and phone Web. Clicking clears the unread dot;
the popover shows the pending-trust count and effective-scope note, offering 「去审核」 (Go to Review) and 「忽略」 (Ignore). After closing, the icon stays; ignoring the current declaration hides it.
Go to Review goes straight to this session's workspace MCP settings; after authorization/revocation, active sessions of the same workspace refresh the hint; ignoring only hides the current declaration.
Existing running sessions (including auto-reconnect) keep the original authorization; new or restarted sessions re-check; a settings refresh only updates its own connection.
The hint and the settings row clearly distinguish the persistent declaration state from the running session's authorization result.
The settings row uses a standalone `untrusted` state and explicit pending-trust copy; when review details are missing it must not falsely report a connection failure, and the trust button stays disabled.

2026-10-30 acceptance: candidate `settings/mcp/manual-review/pending/mcp-failure-guidance.test.ts` passed 2/2 in
`mcp-failure-guidance-final-r5`, covering Configured/Plugin, desktop and 390px phone,
Chinese/English, light/dark themes, concrete stderr redaction and clearing old diagnostics after recovery. The CLI regression passed 57/57; for exact boundaries and
run evidence see the [coverage matrix](testing/conversation-session-e2e-coverage-matrix.md).
