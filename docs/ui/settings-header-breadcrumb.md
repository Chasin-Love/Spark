# Settings Top Breadcrumb

## Goal

The window drag area at the top of the Settings content panel shows the current hierarchy, helping the user keep their sense of position between sections and details inside a section.

```text
current section > in-section detail...
```

## Product Contract

- The default first level is the current Settings section title; no fixed "Settings" root node is shown. When entering plugin management from the standalone plugin marketplace,
  the first level may project the source node `Plugin Marketplace` across the Settings boundary, to preserve the user's way back; when entering directly from
  Settings, `Plugins` is still the first level.
- With only one level the top bar stays empty; the breadcrumb appears only after entering page-level navigation at the second level or deeper.
- A section may append read-only detail levels. Project Memory appends the project name and the filename in turn, forming
  `Memory > Project > File`.
- The breadcrumb only projects existing navigation state; it does not own or persist navigation state. Except the current level, upper levels reuse the section's existing back action,
  returning to the corresponding level on click; the current level stays read-only text.
- The separator uses `ChevronRight` and `text-foreground-subtlest`; upper levels use `ghost + default` buttons, defaulting to
  `text-foreground-subtle`, hovering to `text-foreground`; the last level uses primary text. All levels truncate to one line and must not crowd the
  safe area of Help, the Linux caption menu or the Windows caption controls on the right.
- The Settings path container uses `px-2.5` horizontal padding, consistent with the title bar's compact density.
- Breadcrumb levels and both sides of the separator uniformly use `gap-0`; spacing comes from the level content's own padding.
- The current level's text uses the same `text-ui-base/relaxed` font size, line height and `px-2` as `Button size="default"`
  horizontal padding.
- The breadcrumb container keeps `pointer-events-none`; upper buttons individually restore `pointer-events-auto` and `[app-region:no-drag]`;
  the rest of the title bar stays `[app-region:drag]`.
- When the breadcrumb reaches the second level, hide the Settings outer duplicate section heading (e.g. `Memory`) and remove the detail page's original
  Back button; the back action is uniformly carried by the breadcrumb's upper-level button. First-level pages restore the section heading. The plugin-marketplace source path is
  an exception: in `Plugin Marketplace > Plugins` the first level is an external source, not the current section, so the content area keeps showing the
  `Plugins` heading, ensuring the current page's title stays clear after entering plugin management; after entering a plugin, MCP or Skill detail, the
  `Plugins` intermediate level is still kept.
- New/edit pages for Command, Subagent, MCP and Hook use `text-ui-xl` for the current content title.
- The Settings outer section heading uses `text-ui-settings-title lg:text-ui-settings-title-lg`,
  keeping 24px / 32px line height on narrow screens at the default font size, 30px / 36px line height from `lg` up, scaling with the UI font-size setting.
  A dedicated semantic token is used, avoiding generic font-size classes that would violate the design-system check.
- Model Settings and Usage Stats do not use the breadcrumb; they always keep the content area's heading. Model Settings'
  internal provider navigation and Usage Stats' Tabs are same-page switches, not promoted to page levels.
- Desktop, ordinary Web and Mobile reuse the same hierarchy semantics; non-Electron environments just ignore the app-region styles.

## State Chain

```text
SettingsPage.activeSection ----------------+
                                           |
active section page-level navigation state +--> breadcrumb items --> header
```

A sub-level participates in display only while its owning section is active. After switching sections, old details must not leak into another section.

## Coverage

- Memory: projects, files.
- Plugins: plugin details, installed-plugin management; the detail current-level name, list cards and detail titles uniformly use the localized display name, not the internal canonical name. When no `displayName` is configured, a `-` / `_` separated name like `cloudbase-skills` is formatted as `Cloudbase Skills`. Entering plugin settings directly, the path starts with `Plugins`; entering from the plugin marketplace, it starts with `Plugin Marketplace`, and the `Plugins` intermediate level is kept on the management page and its plugin, MCP and Skill sub-pages.
- Subagents, MCP, Commands, Hooks: new or edit pages.
- Automation: new or edit pages for scheduled tasks and idle tasks.
- Model Settings' provider/plan navigation, Usage Stats' Tabs, and the standalone Skills section's details, confirmation dialogs, authorization, sync, search, filters, scope and in-form Tabs are not page levels and do not enter the breadcrumb. Skill tab details inside Plugins are plugin-management sub-pages and enter the breadcrumb via the plugin path.

## Acceptance

| ID    | Setup            | Action             | Assertions                                 |
| ----- | ---------------- | ------------------ | ------------------------------------------ |
| SHB01 | Settings General | Open settings           | The top bar shows no breadcrumb, keeping the drag area and right safe margin |
| SHB02 | Memory project list | Open Memory        | The top bar shows no breadcrumb                           |
| SHB03 | Memory project detail | Click a project | Shows `Memory > <project name>`                     |
| SHB04 | Memory file body  | Click a file           | Appends the filename                                 |
| SHB05 | Memory detail     | Go back or switch section | The breadcrumb shrinks in sync, leaving no stale levels |
| SHB06 | Memory file body  | Click the project button | Returns to the project file list, the breadcrumb shrinks to two levels |
| SHB07 | Any second-level page | Click the section button | Reuses that section's back action to return to the first-level page |
| SHB08 | Any second-level page | Enter a detail   | Hides the outer section heading, no duplicate Back shown |
| SHB09 | Model Settings   | Switch provider or plan | No breadcrumb in the top bar; the content area keeps showing the heading |
| SHB10 | Usage Stats      | Switch usage Tab       | No breadcrumb in the top bar; the content area keeps showing the heading |
| SHB11 | Settings plugin list | Open a plugin detail | Shows `Plugins > Example Plugin`            |
| SHB12 | Plugin marketplace | Open a marketplace plugin detail | Shows `Plugin Marketplace > Example Plugin` |
| SHB13 | Plugin marketplace | Click Manage Installed | Shows `Plugin Marketplace > Plugins`; the content area keeps the `Plugins` heading |
| SHB14 | Marketplace-sourced plugin management | Open a plugin, MCP or Skill sub-page | Shows `Plugin Marketplace > Plugins > <current page>`; clicking `Plugins` returns to the management page |
