# Settings search

Provides the settings item search entry and settings row locating. Behavior spec: [Settings page sidebar layout](../../../../docs/ui/settings-sidebar-layout.md#设置项模糊搜索).

- SettingsSearch only holds the current dialog and query draft, projecting results from existing categories, translations, and platform visibility, without mounting unselected settings pages.
- SettingsPage receives SettingsSearchResult, follows the original navigation, and holds the single locate target. When a settings row actually mounts, it scrolls, focuses, and highlights by stable id; each hit's highlight fades after about 2 seconds without changing focus or scroll position. An old round expiring does not affect later hits.
- Locating does not operate controls, save config, or change Host or workspace. Query and dialog close have no persistence side effects.
- New fixed settings rows register translation id, owning category, description, and visibility conditions in settingsSearchIndex, and pass the same id to SettingsRow. Dynamic user resources and conditionally granted actions are managed by the original pages.
- index.ts exposes the component, locate context, and hook; contract.ts exposes navigation result and locate id types. Internal matching and the index are not other modules' business state source.
