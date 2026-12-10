# Sidebar Primary Navigation Order

## Background

The WorkspaceSidebar top primary navigation hosts New Task, Command Center search, Automations and the Plugins settings entry. The Automations entry is a task-type capability users check often, so on platforms that support it, it should sit right next to Search, with the Plugins entry fixed below Automations. Mobile `/remote` does not host Automations and keeps only the Plugins entry.

## Spec

The fixed top primary navigation order on desktop and regular Web is:

```text
New Task
  |
  v
Search / Command Center
  |
  v
Automations / 自动化 (automation)
  |
  v
Plugins / 插件 (plugins) (jumps to the `plugins` settings section)
  |
  v
Workspace task view switcher
```

The top primary navigation order on mobile `/remote` is:

```text
New Task
  |
  v
Search / Command Center
  |
  v
Plugins / 插件 (plugins) (jumps to the `plugins` settings section)
  |
  v
Workspace task view switcher
```

Both layouts keep the entry visual style, theme tokens and button sizes consistent with the existing `WorkspaceSidebar` primary navigation buttons.
