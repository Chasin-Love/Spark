/**
 * The settings-scope module manifest (architecture-governance managed module).
 * Layers: contract < domain (pure functions for grouping / default selection / selected item resolution) < app (useSettingsScope state owner, useSettingsScopeForm form device owner) < ui (form device context, offline prompt).
 * When changing requires, update architecture-policy.yaml in sync (the checker validates that the two agree).
 */
export const settingsScopeModule = {
  id: "settings-scope",
  requires: [
    "services",
    "shared",
    "ui",
    "conversation-workspace-target",
    "workspace-config-catalog",
  ],
  provides: ["settings-scope"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
