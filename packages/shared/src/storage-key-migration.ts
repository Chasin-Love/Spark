// Batch 5 (B4): one-time copy of pre-rename localStorage keys to the new names.
// Renderer entry points import this module FIRST (side effect) so the migration finishes
// before any store or hook reads a renamed key. The legacy names are kept ONLY here so
// data written by older versions is picked up; after a successful copy the legacy key is
// removed. Never add keys whose old name must remain readable by other code.
export const LEGACY_LOCAL_STORAGE_KEY_MIGRATIONS: ReadonlyArray<readonly [string, string]> = [
  [
    "forge-theme",
    "spark-theme"
  ],
  [
    "forge-locale",
    "spark-locale"
  ],
  [
    "forge-locale-preference",
    "spark-locale-preference"
  ],
  [
    "forge-interface-mode",
    "spark-interface-mode"
  ],
  [
    "forge-mcp-config",
    "spark-mcp-config"
  ],
  [
    "forge-mcp-enabled-states",
    "spark-mcp-enabled-states"
  ],
  [
    "forge-mcp-deleted-preload",
    "spark-mcp-deleted-preload"
  ],
  [
    "forge-file-manager-navigation-preferences",
    "spark-file-manager-navigation-preferences"
  ],
  [
    "forge-performance-mode",
    "spark-performance-mode"
  ],
  [
    "forge-macos-font-smoothing",
    "spark-macos-font-smoothing"
  ],
  [
    "forge-hide-project-device-names",
    "spark-hide-project-device-names"
  ],
  [
    "forge-code-preview-settings",
    "spark-code-preview-settings"
  ],
  [
    "forge-automations-page-tab",
    "spark-automations-page-tab"
  ],
  [
    "forge-ui-font-size-px",
    "spark-ui-font-size-px"
  ],
  [
    "forge-last-editor-id",
    "spark-last-editor-id"
  ],
  [
    "forge-workspace-expansion",
    "spark-workspace-expansion"
  ],
  [
    "forge-v4-session-workbench-groups:v1",
    "spark-v4-session-workbench-groups:v1"
  ],
  [
    "forge-v4-pane-layout:v2",
    "spark-v4-pane-layout:v2"
  ],
  [
    "forge-v4-pane-layout:v1",
    "spark-v4-pane-layout:v1"
  ],
  [
    "forge-draft-model-migration-notice:v1",
    "spark-draft-model-migration-notice:v1"
  ],
  [
    "forge-workflow-run-acknowledged",
    "spark-workflow-run-acknowledged"
  ],
  [
    "forge-source-update-notifications-v1",
    "spark-source-update-notifications-v1"
  ],
  [
    "forge:sidebar-usage-coding-plan-provider",
    "spark:sidebar-usage-coding-plan-provider"
  ],
  [
    "forge-sidebar-purpose-section-preferences",
    "spark-sidebar-purpose-section-preferences"
  ],
  [
    "forge-settings-last-section",
    "spark-settings-last-section"
  ],
  [
    "forge-project-sidebar-preferences",
    "spark-project-sidebar-preferences"
  ],
  [
    "forge-sidebar-task-preferences",
    "spark-sidebar-task-preferences"
  ],
  [
    "forge-grouped-task-collapsed-groups",
    "spark-grouped-task-collapsed-groups"
  ],
  [
    "forge:side-pane-full-view:floating-anchor",
    "spark:side-pane-full-view:floating-anchor"
  ],
  [
    "forge-notification-enabled",
    "spark-notification-enabled"
  ],
  [
    "forge-notification-sound-enabled",
    "spark-notification-sound-enabled"
  ],
  [
    "forge-task-snapshot-cache:v1",
    "spark-task-snapshot-cache:v1"
  ],
  [
    "forge:workspace-shell:sidebar-auto-hide",
    "spark:workspace-shell:sidebar-auto-hide"
  ],
  [
    "forge:global-notice:v1",
    "spark:global-notice:v1"
  ],
  [
    "forge:workspace-shell:sidebar-width-px",
    "spark:workspace-shell:sidebar-width-px"
  ],
  [
    "forge-cua-permission-status",
    "spark-cua-permission-status"
  ],
  [
    "forge:developer-tools:enabled",
    "spark:developer-tools:enabled"
  ],
  [
    "forge:token-debug:enabled",
    "spark:token-debug:enabled"
  ],
  [
    "forge:auth:jwt-invalid-restart",
    "spark:auth:jwt-invalid-restart"
  ],
  [
    "forge-last-agent-provider",
    "spark-last-agent-provider"
  ],
  [
    "forge-conversation-selections",
    "spark-conversation-selections"
  ],
  [
    "forge-v4-client-id:v1",
    "spark-v4-client-id:v1"
  ],
  [
    "forge-v4-editor-id:v1",
    "spark-v4-editor-id:v1"
  ],
  [
    "forge-settings-section-intent",
    "spark-settings-section-intent"
  ],
  [
    "forge-settings-usage-tab-intent",
    "spark-settings-usage-tab-intent"
  ],
  [
    "forge-settings-plugin-tab-intent",
    "spark-settings-plugin-tab-intent"
  ],
  [
    "forge-settings-plugin-origin-intent",
    "spark-settings-plugin-origin-intent"
  ],
  [
    "forge-settings-plugin-scope-key-intent",
    "spark-settings-plugin-scope-key-intent"
  ],
  [
    "forge-settings-source-server-id-intent",
    "spark-settings-source-server-id-intent"
  ],
  [
    "forge-settings-source-server-details-intent",
    "spark-settings-source-server-details-intent"
  ],
  [
    "forge-settings-model-provider-id-intent",
    "spark-settings-model-provider-id-intent"
  ],
  [
    "forge-settings-hook-workspace-path-intent",
    "spark-settings-hook-workspace-path-intent"
  ],
  [
    "forge-v4-pending-commands:v1",
    "spark-v4-pending-commands:v1"
  ],
  [
    "forge-web-remote-last-device-sid",
    "spark-web-remote-last-device-sid"
  ],
  [
    "forge-web-remote-last-device-mid",
    "spark-web-remote-last-device-mid"
  ],
  [
    "forge-web-remote-device-names",
    "spark-web-remote-device-names"
  ],
  [
    "forgejwttoken",
    "sparkjwttoken"
  ]
];

export const LEGACY_LOCAL_STORAGE_PREFIX_MIGRATIONS: ReadonlyArray<readonly [string, string]> = [
  [
    "forge:usage-entitlement:subscription-v2:",
    "spark:usage-entitlement:subscription-v2:"
  ],
  [
    "forge-v4-composer-project-drafts:v1:",
    "spark-v4-composer-project-drafts:v1:"
  ],
  [
    "forge-command-center-search-history:",
    "spark-command-center-search-history:"
  ],
  [
    "forge-composer-workspace-scope:v1:",
    "spark-composer-workspace-scope:v1:"
  ],
  [
    "forge-model-selection-recent-v1:",
    "spark-model-selection-recent-v1:"
  ],
  [
    "forge-draft-model-migration:v1:",
    "spark-draft-model-migration:v1:"
  ],
  [
    "forge-chat-composer-drafts:v1:",
    "spark-chat-composer-drafts:v1:"
  ],
  [
    "forge:start-plan-reminder:v1:",
    "spark:start-plan-reminder:v1:"
  ],
  [
    "forge-v4-composer-drafts:v1:",
    "spark-v4-composer-drafts:v1:"
  ],
  [
    "forge-pending-task-draft:v1:",
    "spark-pending-task-draft:v1:"
  ],
  [
    "forge-browser-recent-visits:",
    "spark-browser-recent-visits:"
  ],
  [
    "forge-chat-prompt-history:",
    "spark-chat-prompt-history:"
  ],
  [
    "forge-v4-last-session:v1:",
    "spark-v4-last-session:v1:"
  ],
  [
    "forge-composer-recent:v2:",
    "spark-composer-recent:v2:"
  ],
  [
    "forge-task-order:",
    "spark-task-order:"
  ],
  [
    "forge-web-remote-client-id:",
    "spark-web-remote-client-id:"
  ]
];

export function migrateLegacyLocalStorageKeys(storage?: Storage): void {
  let target = storage;
  if (!target) {
    try {
      target = (globalThis as { window?: { localStorage?: Storage } }).window?.localStorage;
    } catch {
      return;
    }
  }
  if (!target) return;

  const renameKey = (legacyKey: string, currentKey: string): void => {
    try {
      const legacyValue = target.getItem(legacyKey);
      if (legacyValue === null) return;
      if (target.getItem(currentKey) === null) {
        target.setItem(currentKey, legacyValue);
      }
      target.removeItem(legacyKey);
    } catch {
      // Storage can throw in restricted modes; skip the key, keep the value.
    }
  };

  for (const [legacyKey, currentKey] of LEGACY_LOCAL_STORAGE_KEY_MIGRATIONS) {
    renameKey(legacyKey, currentKey);
  }

  let keys: string[] = [];
  try {
    keys = Array.from({ length: target.length }, (_, i) => target.key(i)).filter(
      (key): key is string => typeof key === "string",
    );
  } catch {
    return;
  }
  for (const key of keys) {
    for (const [legacyPrefix, currentPrefix] of LEGACY_LOCAL_STORAGE_PREFIX_MIGRATIONS) {
      if (key.startsWith(legacyPrefix)) {
        renameKey(key, currentPrefix + key.slice(legacyPrefix.length));
        break;
      }
    }
  }
}

// Side effect: migrate before any importing module's body runs.
migrateLegacyLocalStorageKeys();
