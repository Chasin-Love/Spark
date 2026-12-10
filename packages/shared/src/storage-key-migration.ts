// Batch 5 (B4): one-time copy of pre-rename localStorage keys to the new names.
// Renderer entry points import this module FIRST (side effect) so the migration finishes
// before any store or hook reads a renamed key. The legacy names are kept ONLY here so
// data written by older versions is picked up; after a successful copy the legacy key is
// removed. Never add keys whose old name must remain readable by other code.
export const LEGACY_LOCAL_STORAGE_KEY_MIGRATIONS: ReadonlyArray<readonly [string, string]> = [
  [
    "zcode-theme",
    "spark-theme"
  ],
  [
    "zcode-locale",
    "spark-locale"
  ],
  [
    "zcode-locale-preference",
    "spark-locale-preference"
  ],
  [
    "zcode-interface-mode",
    "spark-interface-mode"
  ],
  [
    "zcode-mcp-config",
    "spark-mcp-config"
  ],
  [
    "zcode-mcp-enabled-states",
    "spark-mcp-enabled-states"
  ],
  [
    "zcode-mcp-deleted-preload",
    "spark-mcp-deleted-preload"
  ],
  [
    "zcode-file-manager-navigation-preferences",
    "spark-file-manager-navigation-preferences"
  ],
  [
    "zcode-performance-mode",
    "spark-performance-mode"
  ],
  [
    "zcode-macos-font-smoothing",
    "spark-macos-font-smoothing"
  ],
  [
    "zcode-hide-project-device-names",
    "spark-hide-project-device-names"
  ],
  [
    "zcode-code-preview-settings",
    "spark-code-preview-settings"
  ],
  [
    "zcode-automations-page-tab",
    "spark-automations-page-tab"
  ],
  [
    "zcode-ui-font-size-px",
    "spark-ui-font-size-px"
  ],
  [
    "zcode-last-editor-id",
    "spark-last-editor-id"
  ],
  [
    "zcode-workspace-expansion",
    "spark-workspace-expansion"
  ],
  [
    "zcode-v4-session-workbench-groups:v1",
    "spark-v4-session-workbench-groups:v1"
  ],
  [
    "zcode-v4-pane-layout:v2",
    "spark-v4-pane-layout:v2"
  ],
  [
    "zcode-v4-pane-layout:v1",
    "spark-v4-pane-layout:v1"
  ],
  [
    "zcode-draft-model-migration-notice:v1",
    "spark-draft-model-migration-notice:v1"
  ],
  [
    "zcode-workflow-run-acknowledged",
    "spark-workflow-run-acknowledged"
  ],
  [
    "zcode-source-update-notifications-v1",
    "spark-source-update-notifications-v1"
  ],
  [
    "zcode:sidebar-usage-coding-plan-provider",
    "spark:sidebar-usage-coding-plan-provider"
  ],
  [
    "zcode-sidebar-purpose-section-preferences",
    "spark-sidebar-purpose-section-preferences"
  ],
  [
    "zcode-settings-last-section",
    "spark-settings-last-section"
  ],
  [
    "zcode-project-sidebar-preferences",
    "spark-project-sidebar-preferences"
  ],
  [
    "zcode-sidebar-task-preferences",
    "spark-sidebar-task-preferences"
  ],
  [
    "zcode-grouped-task-collapsed-groups",
    "spark-grouped-task-collapsed-groups"
  ],
  [
    "zcode:side-pane-full-view:floating-anchor",
    "spark:side-pane-full-view:floating-anchor"
  ],
  [
    "zcode-notification-enabled",
    "spark-notification-enabled"
  ],
  [
    "zcode-notification-sound-enabled",
    "spark-notification-sound-enabled"
  ],
  [
    "zcode-task-snapshot-cache:v1",
    "spark-task-snapshot-cache:v1"
  ],
  [
    "zcode:workspace-shell:sidebar-auto-hide",
    "spark:workspace-shell:sidebar-auto-hide"
  ],
  [
    "zcode:global-notice:v1",
    "spark:global-notice:v1"
  ],
  [
    "zcode:workspace-shell:sidebar-width-px",
    "spark:workspace-shell:sidebar-width-px"
  ],
  [
    "zcode-cua-permission-status",
    "spark-cua-permission-status"
  ],
  [
    "zcode:developer-tools:enabled",
    "spark:developer-tools:enabled"
  ],
  [
    "zcode:token-debug:enabled",
    "spark:token-debug:enabled"
  ],
  [
    "zcode:auth:jwt-invalid-restart",
    "spark:auth:jwt-invalid-restart"
  ],
  [
    "zcode-last-agent-provider",
    "spark-last-agent-provider"
  ],
  [
    "zcode-conversation-selections",
    "spark-conversation-selections"
  ],
  [
    "zcode-v4-client-id:v1",
    "spark-v4-client-id:v1"
  ],
  [
    "zcode-v4-editor-id:v1",
    "spark-v4-editor-id:v1"
  ],
  [
    "zcode-settings-section-intent",
    "spark-settings-section-intent"
  ],
  [
    "zcode-settings-usage-tab-intent",
    "spark-settings-usage-tab-intent"
  ],
  [
    "zcode-settings-plugin-tab-intent",
    "spark-settings-plugin-tab-intent"
  ],
  [
    "zcode-settings-plugin-origin-intent",
    "spark-settings-plugin-origin-intent"
  ],
  [
    "zcode-settings-plugin-scope-key-intent",
    "spark-settings-plugin-scope-key-intent"
  ],
  [
    "zcode-settings-source-server-id-intent",
    "spark-settings-source-server-id-intent"
  ],
  [
    "zcode-settings-source-server-details-intent",
    "spark-settings-source-server-details-intent"
  ],
  [
    "zcode-settings-model-provider-id-intent",
    "spark-settings-model-provider-id-intent"
  ],
  [
    "zcode-settings-hook-workspace-path-intent",
    "spark-settings-hook-workspace-path-intent"
  ],
  [
    "zcode-v4-pending-commands:v1",
    "spark-v4-pending-commands:v1"
  ],
  [
    "zcode-web-remote-last-device-sid",
    "spark-web-remote-last-device-sid"
  ],
  [
    "zcode-web-remote-last-device-mid",
    "spark-web-remote-last-device-mid"
  ],
  [
    "zcode-web-remote-device-names",
    "spark-web-remote-device-names"
  ],
  [
    "zcodejwttoken",
    "sparkjwttoken"
  ]
];

export const LEGACY_LOCAL_STORAGE_PREFIX_MIGRATIONS: ReadonlyArray<readonly [string, string]> = [
  [
    "zcode:usage-entitlement:subscription-v2:",
    "spark:usage-entitlement:subscription-v2:"
  ],
  [
    "zcode-v4-composer-project-drafts:v1:",
    "spark-v4-composer-project-drafts:v1:"
  ],
  [
    "zcode-command-center-search-history:",
    "spark-command-center-search-history:"
  ],
  [
    "zcode-composer-workspace-scope:v1:",
    "spark-composer-workspace-scope:v1:"
  ],
  [
    "zcode-model-selection-recent-v1:",
    "spark-model-selection-recent-v1:"
  ],
  [
    "zcode-draft-model-migration:v1:",
    "spark-draft-model-migration:v1:"
  ],
  [
    "zcode-chat-composer-drafts:v1:",
    "spark-chat-composer-drafts:v1:"
  ],
  [
    "zcode:start-plan-reminder:v1:",
    "spark:start-plan-reminder:v1:"
  ],
  [
    "zcode-v4-composer-drafts:v1:",
    "spark-v4-composer-drafts:v1:"
  ],
  [
    "zcode-pending-task-draft:v1:",
    "spark-pending-task-draft:v1:"
  ],
  [
    "zcode-browser-recent-visits:",
    "spark-browser-recent-visits:"
  ],
  [
    "zcode-chat-prompt-history:",
    "spark-chat-prompt-history:"
  ],
  [
    "zcode-v4-last-session:v1:",
    "spark-v4-last-session:v1:"
  ],
  [
    "zcode-composer-recent:v2:",
    "spark-composer-recent:v2:"
  ],
  [
    "zcode-task-order:",
    "spark-task-order:"
  ],
  [
    "zcode-web-remote-client-id:",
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
