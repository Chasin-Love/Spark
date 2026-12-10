# 15: Scope menu grouped by device

Status: done

> The menu structure was revised by [19: Scope 菜单的项目收进各设备的子菜单 (projects folded into each device submenu)](19-scope-menu-project-submenu.md): the first level no longer flattens projects. The design draft below is kept as this ticket's structure at the time.

**Parent:** [数据同步：把本机配置推送到远端设备 (data sync: pushing local config to remote devices)](../../remote/data-sync.md)

**What to build:** All config settings pages using the shared Scope menu (plugins, MCP, skills, subagents, commands, hooks) switch to grouping by device:

- Under「本机」list「用户」and the local projects; each online remote device gets its device name as a header, with「用户」and that device's projects listed under it.
- The trigger shows「设备 · 用户」or「设备 · 项目」, local carrying the device name too (e.g.「本机 · 用户」), so the user always knows which device they are changing.
- Remote devices' user-level config can be edited directly without opening a remote project.
- When settings open, the「用户」of the device holding the current workspace is selected by default.

This also removes the inconsistent User scope ownership across pages today: subagents always wrote local, while commands, hooks, skills and MCP followed the current workspace.

The memory viewing page is out of scope for this ticket, unchanged this round.

**Blocked by:** [14: 旧同步入口统一与旧弹窗删除 (unifying legacy sync entries, removing old dialogs)](14-route-legacy-sync-entries.md)

```text
[Ubuntu Server · 用户 ▾]
 ┌──────────────────────┐
 │ Local                │
 │  ○ User              │
 │  ○ z-code             │
 │ ──────────────────── │
 │ Ubuntu Server         │
 │  ● User   ← remote ~/.spark, via source-settings attachment
 │  ○ api-service        │
 │ ──────────────────── │
 │ Ubuntu 24.04（WSL）   │
 │  ○ User              │
 └──────────────────────┘
offline devices are not listed
```

## Acceptance criteria

- [x] The menu structure follows the design draft: device headers, flattened「用户」and projects, dividers between devices; the separate「工作区」subheading is gone; offline devices are not listed.
- [x] Data comes from the config catalog table, grouped by hostId; device names come from the local Source device records. No new catalog source of truth.
- [x] A remote device's「用户」reads/writes through that device's source-settings attachment, no project open required; remote projects keep the existing config-dedicated service resolution.
- [x] Default selection rule: a local tab gets「本机 · 用户」, a remote tab gets「该设备 · 用户」. Every page applies this rule uniformly, removing the subagent page's special "User always writes local" handling.
- [x] The trigger shows「设备 · 用户」or「设备 · 项目」, device name first; local shows「本机 · 用户」or「本机 · 项目」. The separator dot uses the secondary text color from `DESIGN.md`.
- [x] The memory viewing page is unchanged: still reads only the local memory catalog, not grouped by device.
- [x] After the selected device goes offline, that page's reads and writes all fail with a notice (fail-closed), never falling back to local and never showing a writable stale snapshot; late results belong only to their original target.
- [x] The sync button on the skills, MCP and plugins settings pages changed: it shows only when an online remote device's「用户」is selected, and clicking opens that device's data-sync dialog located at the matching category.
- [x] Phone and Web cannot use this to request a source-settings attachment; the existing platform gate stays.
- [x] Revised the settings-page ownership table in the SSH remote state authority boundary doc, the subagent settings page spec's User scope rule, and the「其它能力页使用各自 Scope」description in R3 main spec §8.2.
- [x] Chinese and English copy complete; readable in light and dark themes.
- [x] Tests added before code changes.

## Verification

- Unit tests: grouping structure, offline device filtering, the default selection rule, trigger copy ordering (including「本机 · 用户」), remote「用户」using the source-settings service, fail-closed when offline, and the sync button's display condition.
- Seam ③: open subagent settings in a remote tab, defaulting to「该设备 · 用户」; create a subagent and assert the write lands remote; switch to「本机 · 用户」and assert the write lands local; from a local tab select a remote device「用户」and edit a command, asserting the write lands remote.
