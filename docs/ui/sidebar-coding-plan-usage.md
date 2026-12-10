# Sidebar Coding Plan Usage

## Background

The remaining quota entry in the workspace sidebar footer sits next to the current workspace, so it should express “当前模型连接方式会消耗的那一份 Coding Plan 额度” (the share of Coding Plan quota the current model connection consumes), not an account-level overview.

## Rules

- The sidebar remaining quota shows one source only, with no switching between multiple personal / team sources in the footer menu.
- When the current workspace connects via a personal Coding Plan, query and show the personal Coding Plan remaining quota; with no entitlement the entry is hidden.
- When the current workspace connects via a BigModel Team Plan, query and show that team project's remaining quota; with no entitlement or missing team project context the entry is hidden.
- When the current workspace connects via an API Key, Start Plan, an ordinary custom provider or a native provider, no Coding Plan remaining quota is shown.
- An entitlement on another source in the account must not trigger a fallback sidebar entry; for example, when the current connection is a personal Coding Plan but personal has no entitlement and Team does, the sidebar shows nothing, avoiding misleading the user into thinking the current send consumes Team quota.

## Header

- The panel header shows the Coding Plan title on the left.
- In the panel header the ownership label follows right after the Coding Plan title:
  - Personal Coding Plan: `Individual` / `个人`
  - Team Plan: `Team` / `团队`
- The label only expresses quota ownership, offering no switching.
- The Team Plan source name uniformly shows as `BigModel - <organization name>`; when `organizationName` is missing, no Team Plan usage source is created, avoiding the generic `BigModel - Coding Plan` or a blank source.

## Input box Usage overlay

- The overlay keeps a compact one-to-three column quota layout.
- The overlay prioritizes quota name, remaining percentage and progress bar. The reset time is measured in JavaScript against the current column width: when the full “百分比 · 时间” (percentage · time) fits it shows; when it overflows, only the time hides.
- After font or overlay size changes, `ResizeObserver` remeasures, avoiding date wrap squeezing quota columns at large font sizes; the full time info always stays in the settings page 「使用统计」 (usage stats).

## Sidebar profile badge

- The small badge next to the sidebar avatar is an account-level Coding Plan badge, no longer following the current workspace connection.
- With a personal Coding Plan the account shows the personal plan level, for example `Pro` / `Max`.
- With no personal Coding Plan but a Team Plan, it uniformly shows `Team` / `团队`.
- With both a personal Coding Plan and a Team Plan, the personal plan level wins.
- The `使用统计` entry in the sidebar avatar menu sits above the upgrade entry, opening the settings page 「使用统计」 (usage stats), preferably landing on the coding plan source.

## Settings usage Coding Plan

- The settings page 「使用统计」 (usage stats) is an account-level stats view, no longer following the current workspace connection.
- The top tabs expand to every available stats source in the account: `应用用量` (app usage), personal `个人套餐` (personal plan), and each Team Plan organization name.
- With a personal Coding Plan the account shows the personal `个人套餐` tab; with several personal Coding Plan sources, distinguish them by provider name.
- With a Team Plan, each team project shows as its own tab, and the tab copy shows only `organizationName`, with no project, id or product fallback.
- Clicking a personal Coding Plan tab shows only that personal source's quota and usage stats.
- Clicking a Team Plan project tab shows only that team project's quota and usage stats, and requests must carry `organizationId` / `projectId`.
- When the current connection is an API Key, Start Plan, an ordinary custom provider or a native provider, it does not affect the usage stats page showing the account's existing Coding Plan sources.

## Implementation constraints

- The current connection follows the workspace's `selectedSupplierKey`.
- BigModel Team Plan still reuses the `builtin:bigmodel-coding-plan` provider; the concrete team project comes from the `team-plan:*` selected key in `modelProviderFamilySelectedKeys.bigmodel`.
- Team Plan quota queries must carry `organizationId` / `projectId`, letting the service layer copy and use the team project API Key.
