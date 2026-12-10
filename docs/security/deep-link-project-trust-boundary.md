# Trust boundary of Deep Links and project config

> Status: Implemented (2026-08-06)
>
> Related spec: `docs/specs/workspace-hook-trust.md`

## Background

Spark Desktop supports `forge://workspace/open?path=...` to open a local workspace, and within the project discovery scope it also reads
the Hook declarations in `forge.json` and `.spark/config.json`, and the subagent profiles in `.spark/agents/*.md`.
External deep links, repository files and remote workspaces are not user-level trusted config: confirming "open this directory" does not equal confirming
"run the code in the directory".

## Security boundary

- The Windows `forge://` protocol command must place the external URL after `--`: in production
  `"<Forge.exe>" "--" "%1"`, in development `"<electron.exe>" "<entry>" "--" "%1"`.
  `registerDeepLinkProtocol` is the registration owner; every normal startup overwrites the old registration, to avoid keeping an unsafe template.
- Windows packaged artifacts turn off `enableNodeCliInspectArguments` before signing, so that even when an old registration has not yet been updated
  `--inspect` / `--inspect-brk` cannot start the main process debugger. This setting does not modify the unpackaged development Electron,
  nor does it turn off the `runAsNode` needed for Agent startup.
- Argument isolation must happen before Electron's native startup parsing. URL validation in the application JavaScript and the single-instance lock
  cannot replace this boundary; OAuth, payment, workspace and share callbacks keep their original routing and validation.
- `forge://workspace/open` is external input and cannot be treated as equivalent to the user choosing a directory inside the app.
- The workspace path passed in by a deep link must reject UNC / network paths before any filesystem probe.
- Opening a local directory from a deep link requires user confirmation first; when the user cancels, the workspace path must not be cached or delivered.
- Deep-link confirmation authorizes only opening the path and does not establish Workspace Hook Trust.
- Project config accepts only extension declarations and enable/disable: `mcp`, `hooks`, `plugins.enabledPlugins`, `plugins.dirs` (only as candidates awaiting trust),
  `skill`, `command`, and the `skills[absolute path]` switch compatible with the settings page. The auto-discovered `forge.json`,
  `.spark/config.json` and the explicit `projectConfigPath` use the same allowlist.
- In project config, `network` (including proxy, CA, No Proxy, timeouts), `storage` (including the root directory and session DB),
  `permission`、`features`、`memory`、`modelStream`、`logging`、`ui`、`toolConcurrency`、
  `modelAnomalyGuard`, the runtime parameters of `skills`, and plugin global switches, marketplaces and uninstall records all take no effect; `plugins.dirs` does not enter executable config.
  These fields are excluded before schema validation, and illegal values cannot invalidate the valid extension declarations in the same file. New fields are not open to projects by default.
- All `plugins.options` in project files are stripped. A plugin's `userConfig` can enter MCP commands, arguments, environment variables and URLs,
  and values provided by the repository must not be trusted just because the plugin is installed; plugin startup behavior, including interpreter probing, may come before tool-call approval.
  Project options explicitly saved by the settings page or CLI can still override user defaults, but are written only to the Host user-private
  `plugin-secrets.json`, isolated by workspace root, reusing the existing lock and atomic write. Ordinary options apply the same way.
  Values in old project files are not migrated automatically and not read back as a fallback; the user must save them again in the settings page. After clearing a project value it falls back to the trusted outer layer or the user value.
- User config, environment variables injected by the settings page and trusted startup arguments continue to control runtime parameters; custom certificates still allow the user to specify any path.
  The user storage and plugin inventory root directories must not be redirected by project files, including the standalone workspace storage query entry.
- Project-level `forge.json` and `.spark/config.json` Hook declarations are treated as untrusted code and by default cannot enter the executable path.
- Discovery only produces an immutable `WorkspaceHookBundleSnapshot`; Runtime admission must complete before the Hook lifecycle and process startup.
- Persistent Trust is hit only by `workspaceIdentity + hookDeclarationDigest`; the bundle digest ensures that the review and execution snapshots are consistent.
- Trust can be established only by a trusted Host's review in `设置 → 钩子 → 工作区` (Settings, Hooks, Workspace), or by the explicit `forge hooks trust` command; the repository, environment variables and ordinary permission answers cannot authorize it.
- Managed `deny` outranks persistent Trust and takes effect at the next dispatch gate.
- User-level Hooks and enabled plugin Hooks keep running under their own existing trusted-source rules. Hooks of enabled plugins (including third-party marketplaces) currently execute as usual,
  and the plugin itself is not isolated; the `permissionMode` rules below cannot defend against a malicious plugin.
- The frontmatter `permissionMode` of a subagent profile is handled by source. When the parent session is guarded, any source's
  `bypassPermissions` and `dontAsk` are first tightened to guarded.
  - User level (`agents/` under the user storage root, default `~/.spark/agents`): takes effect as declared.
  - Project-level `.spark/agents/*.md` (including additional directories): ignored, and the child session inherits the parent session mode.
  - Plugin agents (the default `agents/` directory and directories declared by the manifest `agents`; same rule for official and third-party):
    take effect only when stricter than the parent session mode, otherwise inherit the parent session mode.
    Strictness from strict to loose is plan, build, edit, guarded, yolo; `bypassPermissions` and `dontAsk` map to yolo,
    so they do not take effect; `auto` is not yet implemented, does not take part in the comparison, and is handled as inherit.
    This order is arranged by each mode's default policy. Exception: guarded approves dangerous commands before allow rules, and when the user has configured
    allow rules, build and edit may let through commands that guarded would still ask about.
  - What the plugin rule defends against: after the model delegates a task to a plugin agent, a loose mode declared by the plugin lets model-generated commands in the child session skip approval.

## Rollout and rollback

```text
项目 JSON → 扩展字段白名单 → MCP trust / Hook admission / 已安装插件启停
设置页或 CLI 显式保存项目选项 → Host 用户私有存储 → 按 workspace root 叠加 → 插件 MCP
用户配置 + 可信启动输入 → 网络、CA、存储与其他运行参数 → Agent adapter
```

```text
外部 URL → Windows 协议注册 owner 写入的 exe [entry] -- URL
         → Electron 将 -- 后的内容作为数据 → 既有 Deep Link 路由与确认
旧注册 → 新 Windows 产物的 Inspector fuse 拒绝调试参数 → 正常启动后重写安全注册
```

```text
trusted embedder / Host
  ├─ workspaceHookTrustEnabled = false
  │    -> project Hook hard block
  │    -> 不读取 Trust store
  │    -> 不创建 review request
  │    -> 保留磁盘上的 Trust records
  └─ workspaceHookTrustEnabled = true
       -> discovery snapshot
       -> managed policy
       -> persistent Trust evaluation
       -> pending review or admitted dispatch
```

`ForgeAppOptions.workspaceHookTrustEnabled` is a trusted bootstrap input and is not parsed from workspace/project config or environment variables.
The generic App factory defaults to off; the Desktop/Web/Mobile workspace Hosts of the Spark Protocol turn it on explicitly at the trusted boundary. When a security problem appears,
the Host can turn this field off to restore the hard block, without deleting user records. The flag only decides whether to enter Trust admission, and never means automatic trust.

## Observability and privacy

Workspace Hook Trust records low-frequency structured events through the existing Logger Port, including review created, trust selected,
timeout, superseded, snapshot mismatch, policy block, Trust store failure and toggle/rebuild failure.
Logs contain only stable reason codes, generation, the SHA-256 digest of the workspace identity, and short digests of the bundle/declaration digest;
they must not record command text, script content, source paths, Trust payloads or interaction response bodies.

## Verification points

- Neither of the two auto-discovered files, subdirectory overrides or the explicit project config can override the user's network, certificate, storage, permission or other runtime parameters.
- With no user network config, the project proxy cannot receive requests and the project CA is not read; the same CA set explicitly through user config can still be used.
- A project file containing illegal runtime parameters or plugin options can still provide valid MCP, Hook candidates, plugin enable/disable and skill/command switches.
- Repository plugin options cannot override the interpreter path, environment variables, URLs or user secrets; startup reads must not migrate these values.
  After explicitly saving ordinary project options they are usable at runtime and the repository config does not contain the value; reload, clear, nested projects and different projects stay isolated.
- Project MCP still must pass the existing connection trust, Hook declarations still enter the non-executable snapshot first; a forged install root cannot enter discovery.
- Project `plugins.dirs` only produces candidates awaiting trust: a directory plugin that does not hit "Trust identity + plugin root + declaration digest" in the user-domain record
  is forcibly disabled and does not parse Hooks, MCP, skills, commands or Agents; a same-name record file in the repository is not read.
  For the rules see [Manual trust of project directory plugins](../plugins/workspace-plugin-dir-trust.md).

- Windows production and development registrations both put `--` before the URL, and repeated registration still keeps the safe template; macOS/Linux
  registration behavior is unchanged, and registration failure still logs the original warning.
- After adding `--`, OAuth, payment, workspace and share URLs stay unchanged in cold-start argument parsing and single-instance delivery.
- On a real Electron startup, `--inspect`, `--inspect-brk` and `--remote-debugging-port` after `--`
  must not open the debugger; Windows release packages must also verify the Inspector fuse is turned off, covering the old-registration upgrade scenario.
- Windows release acceptance covers fresh install, old-registration upgrade, cold start and an existing instance, and the path through which the browser actually opens the protocol.
- A UNC deep link does not call filesystem stat and does not deliver `OpenWorkspacePath`.
- When the user cancels the deep link confirmation, the directory is not opened.
- After the user confirms a local directory, untrusted project Hooks still cannot execute.
- When the flag is off, even if an exact record already exists in the Trust store, `workspace_hooks_feature_disabled` is returned, with no record read and no review sent.
- When the flag is on, execution happens only on an exact declaration digest hit; after a config change the affected declarations are reviewed again.
- Managed deny can override an existing record and block later dispatch.
- Stale task/run/remoteSession/generation/snapshot responses are rejected before store mutation.
- The permission boundaries of user-level Hooks, plugin Hooks and project subagents are not expanded by this rollout gate.
