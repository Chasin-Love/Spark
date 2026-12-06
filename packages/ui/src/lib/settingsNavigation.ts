/* eslint-disable max-lines -- settings navigation intents centrally manage sessionStorage, event bridging and parse validation; splitting would make one-shot intent consumption order harder to guarantee. */
import { logger } from "@/logger.js";

export type SettingsSectionId =
  | "general"
  | "agentBehavior"
  | "appearance"
  | "migration"
  | "browser"
  | "modelProvider"
  | "remoteDevices"
  | "dataSync"
  | "personalization"
  | "memory"
  | "plugin"
  | "mcp"
  | "skill"
  | "plugins"
  | "projects"
  | "archives"
  | "shares"
  | "usage"
  | "subagents"
  | "commands"
  | "hooks"
  | "workspaceFileSearch"
  | "computerUse"
  | "automations"
  | "recipes"
  | "shortcuts";

export type SettingsUsageTabTarget = "app" | "codingPlan";
export type SettingsPluginTabTarget = "plugins" | "mcps" | "skills" | "commands";
export type SettingsPluginNavigationOrigin = "plugin-store";

const SETTINGS_SECTION_INTENT_KEY = "spark-settings-section-intent",
  SETTINGS_USAGE_TAB_INTENT_KEY = "spark-settings-usage-tab-intent",
  SETTINGS_PLUGIN_TAB_INTENT_KEY = "spark-settings-plugin-tab-intent",
  SETTINGS_PLUGIN_ORIGIN_INTENT_KEY = "spark-settings-plugin-origin-intent",
  SETTINGS_PLUGIN_SCOPE_KEY_INTENT_KEY = "spark-settings-plugin-scope-key-intent";
const SETTINGS_SOURCE_SERVER_ID_INTENT_KEY = "spark-settings-source-server-id-intent";
const SETTINGS_SOURCE_SERVER_DETAILS_INTENT_KEY = "spark-settings-source-server-details-intent";
const SETTINGS_MODEL_PROVIDER_ID_INTENT_KEY = "spark-settings-model-provider-id-intent";
const SETTINGS_HOOK_WORKSPACE_PATH_INTENT_KEY = "spark-settings-hook-workspace-path-intent";
const SETTINGS_SECTION_INTENT_EVENT = "spark:settings-section-intent",
  SETTINGS_LAST_SECTION_STORAGE_KEY = "spark-settings-last-section";
const HIDDEN_SETTINGS_SECTIONS = new Set<SettingsSectionId>([
  // Product semantics: scheduled tasks are a workspace main view and can no longer appear as a settings page section.
  // Note: hooks is already a formal settings page section and is not in this list.
  "automations",
  // The old plugin marketplace has moved out of the settings page; the id is kept only for migrating historical preferences and old calls.
  "plugins",
  // The workspace search (.zcodeignore) settings entry is hidden for now: the rules file still takes effect and can be edited manually,
  // and the edit page code is kept; removing it from here re-enables it.
  "workspaceFileSearch",
]);

export interface SettingsSectionIntentEventDetail {
  section: SettingsSectionId;
  pluginTab?: SettingsPluginTabTarget;
  pluginOrigin?: SettingsPluginNavigationOrigin;
  pluginScopeKey?: string;
  usageTab?: SettingsUsageTabTarget;
  modelProviderId?: string;
  sourceServerId?: string;
  sourceServerDetails?: boolean;
  /** The conversation cwd of a managed-worktree task's "go review"; the hooks settings page discovers declarations by it (D23). */
  hookWorkspacePath?: string;
}

export interface SettingsModelProviderTarget {
  providerId: string;
}

function isSettingsSectionId(value: string): value is SettingsSectionId {
  return (
    value === "general" ||
    value === "agentBehavior" ||
    value === "appearance" ||
    value === "migration" ||
    value === "browser" ||
    value === "modelProvider" ||
    value === "remoteDevices" ||
    value === "dataSync" ||
    value === "personalization" ||
    value === "memory" ||
    value === "plugin" ||
    value === "mcp" ||
    value === "skill" ||
    value === "plugins" ||
    value === "projects" ||
    value === "archives" ||
    value === "shares" ||
    value === "usage" ||
    value === "subagents" ||
    value === "commands" ||
    value === "hooks" ||
    value === "workspaceFileSearch" ||
    value === "computerUse" ||
    value === "automations" ||
    value === "recipes" ||
    value === "shortcuts"
  );
}

export function isSettingsSectionEnabled(section: SettingsSectionId): boolean {
  return !HIDDEN_SETTINGS_SECTIONS.has(section);
}

export function resolveSettingsSection(
  section: SettingsSectionId,
  fallbackSection: SettingsSectionId = "general",
): SettingsSectionId {
  if (section === "plugins") return "plugin";
  return isSettingsSectionEnabled(section) ? section : fallbackSection;
}

function getLocalStorage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch (error) {
    // Some WebViews / mobile remote-control containers may disable localStorage.
    // The settings page section memory is only a UI preference; when storage is unavailable it falls back to the default entry and must never block opening the settings page.
    logger.warn("[settingsNavigation] localStorage is unavailable", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function readLastSettingsSectionPreference(
  fallbackSection: SettingsSectionId = "general",
): SettingsSectionId {
  const storage = getLocalStorage();
  if (!storage) {
    return fallbackSection;
  }

  try {
    const raw = storage.getItem(SETTINGS_LAST_SECTION_STORAGE_KEY);
    // The old section id has been merged into plugin; migrate the persisted value so the historical route semantics stop spreading.
    if (raw === "plugins") {
      storage.setItem(SETTINGS_LAST_SECTION_STORAGE_KEY, "plugin");
      setPendingPluginTab("plugins");
      return "plugin";
    }
    if (raw === "skills") {
      storage.setItem(SETTINGS_LAST_SECTION_STORAGE_KEY, "skill");
      return "skill";
    }
    // The old "code preview" has been merged into "appearance"; keep the migration semantics of the user's last stayed position.
    if (raw === "codePreview") {
      storage.setItem(SETTINGS_LAST_SECTION_STORAGE_KEY, "appearance");
      return "appearance";
    }
    if (raw && isSettingsSectionId(raw)) {
      return resolveSettingsSection(raw, fallbackSection);
    }
    if (raw !== null) {
      storage.removeItem(SETTINGS_LAST_SECTION_STORAGE_KEY);
    }
  } catch (error) {
    logger.warn("[settingsNavigation] Failed to read the last settings section", {
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return fallbackSection;
}

export function writeLastSettingsSectionPreference(section: SettingsSectionId): void {
  const resolvedSection = resolveSettingsSection(section);
  const storage = getLocalStorage();
  if (!storage) {
    return;
  }

  try {
    storage.setItem(SETTINGS_LAST_SECTION_STORAGE_KEY, resolvedSection);
  } catch (error) {
    logger.warn("[settingsNavigation] Failed to write the last settings section", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export function consumeInitialSettingsSection(
  fallbackSection: SettingsSectionId = "general",
): SettingsSectionId {
  const lastSection = readLastSettingsSectionPreference(fallbackSection);
  // An ordinary settings-page open used to hard-code consumePendingSettingsSection's fallback to
  // modelProvider, so even with no explicit jump intent it always landed on "Model Providers". Here the last stayed section is read first,
  // then one-shot intents like quickpick / manage-models override it, preserving the direct-jump semantics of explicit entries.
  return resolveSettingsSection(consumePendingSettingsSection(lastSection), lastSection);
}

export function setPendingSettingsSection(section: SettingsSectionId): void {
  setPendingSettingsSectionIntent(section);
}

export function setPendingSettingsUsageIntent(): void {
  // The usage-stats entry only opens the Usage section; it does not force-override which specific stats tab the user wants.
  setPendingSettingsSectionIntent("usage");
}

export function setPendingSettingsUsageCodingPlanIntent(): void {
  // The remaining-quota details entry needs to jump straight to the Coding Plan usage stats;
  // the avatar-menu entry only opens the Usage section, so it never overrides the stats tab the user viewed last.
  setPendingSettingsSectionIntent("usage", { usageTab: "codingPlan" });
}

export function setPendingSettingsPluginIntent(
  tab: SettingsPluginTabTarget,
  options: {
    origin?: SettingsPluginNavigationOrigin;
    scopeKey?: string;
  } = {},
): void {
  const section =
    tab === "mcps"
      ? "mcp"
      : tab === "skills"
        ? "skill"
        : tab === "commands"
          ? "commands"
          : "plugin";
  setPendingSettingsSectionIntent(section, {
    pluginTab: tab === "plugins" ? tab : undefined,
    pluginOrigin: options.origin,
    pluginScopeKey: options.scopeKey,
  });
}

export function setPendingSettingsSectionIntent(
  section: SettingsSectionId,
  options: {
    pluginTab?: SettingsPluginTabTarget;
    pluginOrigin?: SettingsPluginNavigationOrigin;
    pluginScopeKey?: string;
    modelProviderId?: string;
    sourceServerId?: string;
    sourceServerDetails?: boolean;
    usageTab?: SettingsUsageTabTarget;
    hookWorkspacePath?: string;
  } = {},
): void {
  if (typeof window === "undefined") {
    return;
  }
  const hookWorkspacePath =
    section === "hooks" ? options.hookWorkspacePath?.trim() || undefined : undefined;

  try {
    window.sessionStorage.setItem(SETTINGS_SECTION_INTENT_KEY, section);
    if (options.pluginTab) {
      window.sessionStorage.setItem(SETTINGS_PLUGIN_TAB_INTENT_KEY, options.pluginTab);
    } else {
      window.sessionStorage.removeItem(SETTINGS_PLUGIN_TAB_INTENT_KEY);
    }
    if (options.pluginOrigin) {
      window.sessionStorage.setItem(SETTINGS_PLUGIN_ORIGIN_INTENT_KEY, options.pluginOrigin);
    } else {
      window.sessionStorage.removeItem(SETTINGS_PLUGIN_ORIGIN_INTENT_KEY);
    }
    const normalizedPluginScopeKey = options.pluginScopeKey?.trim();
    if (normalizedPluginScopeKey) {
      window.sessionStorage.setItem(SETTINGS_PLUGIN_SCOPE_KEY_INTENT_KEY, normalizedPluginScopeKey);
    } else {
      window.sessionStorage.removeItem(SETTINGS_PLUGIN_SCOPE_KEY_INTENT_KEY);
    }
    if (options.usageTab) {
      window.sessionStorage.setItem(SETTINGS_USAGE_TAB_INTENT_KEY, options.usageTab);
    }
    if (section === "remoteDevices" && options.sourceServerId?.trim()) {
      window.sessionStorage.setItem(
        SETTINGS_SOURCE_SERVER_ID_INTENT_KEY,
        options.sourceServerId.trim(),
      );
    } else {
      window.sessionStorage.removeItem(SETTINGS_SOURCE_SERVER_ID_INTENT_KEY);
    }
    if (
      section === "remoteDevices" &&
      options.sourceServerId?.trim() &&
      options.sourceServerDetails
    ) {
      window.sessionStorage.setItem(SETTINGS_SOURCE_SERVER_DETAILS_INTENT_KEY, "true");
    } else {
      window.sessionStorage.removeItem(SETTINGS_SOURCE_SERVER_DETAILS_INTENT_KEY);
    }
    if (options.modelProviderId) {
      window.sessionStorage.setItem(SETTINGS_MODEL_PROVIDER_ID_INTENT_KEY, options.modelProviderId);
    } else {
      window.sessionStorage.removeItem(SETTINGS_MODEL_PROVIDER_ID_INTENT_KEY);
    }
    if (hookWorkspacePath) {
      window.sessionStorage.setItem(SETTINGS_HOOK_WORKSPACE_PATH_INTENT_KEY, hookWorkspacePath);
    } else {
      window.sessionStorage.removeItem(SETTINGS_HOOK_WORKSPACE_PATH_INTENT_KEY);
    }
  } catch {
    // Ignore browser storage exceptions; the main flow is unaffected.
  }

  // When the settings page is already open it does not remount, and merely writing sessionStorage has no subscriber to respond.
  // Re-emit the custom event in the same window, so an already-open SettingsPage also jumps to the quickpick-designated section immediately.
  window.dispatchEvent(
    new CustomEvent<SettingsSectionIntentEventDetail>(SETTINGS_SECTION_INTENT_EVENT, {
      detail: {
        section,
        pluginTab: options.pluginTab,
        pluginOrigin: options.pluginOrigin,
        pluginScopeKey: options.pluginScopeKey?.trim() || undefined,
        usageTab: options.usageTab,
        modelProviderId: options.modelProviderId,
        hookWorkspacePath,
        ...(section === "remoteDevices" && options.sourceServerId?.trim()
          ? {
              sourceServerId: options.sourceServerId.trim(),
              ...(options.sourceServerDetails ? { sourceServerDetails: true } : {}),
            }
          : {}),
      },
    }),
  );
}

function clearPendingSettingsSectionIntent(): void {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.sessionStorage.removeItem(SETTINGS_SECTION_INTENT_KEY);
    window.sessionStorage.removeItem(SETTINGS_SOURCE_SERVER_ID_INTENT_KEY);
    window.sessionStorage.removeItem(SETTINGS_SOURCE_SERVER_DETAILS_INTENT_KEY);
    window.sessionStorage.removeItem(SETTINGS_USAGE_TAB_INTENT_KEY);
    window.sessionStorage.removeItem(SETTINGS_MODEL_PROVIDER_ID_INTENT_KEY);
    window.sessionStorage.removeItem(SETTINGS_PLUGIN_TAB_INTENT_KEY);
    window.sessionStorage.removeItem(SETTINGS_PLUGIN_ORIGIN_INTENT_KEY);
    window.sessionStorage.removeItem(SETTINGS_PLUGIN_SCOPE_KEY_INTENT_KEY);
    window.sessionStorage.removeItem(SETTINGS_HOOK_WORKSPACE_PATH_INTENT_KEY);
  } catch {
    // Ignore browser storage exceptions; the main flow is unaffected.
  }
}

export function consumePendingSettingsSection(
  fallbackSection: SettingsSectionId = "general",
): SettingsSectionId {
  if (typeof window === "undefined") {
    return fallbackSection;
  }

  try {
    const raw = window.sessionStorage.getItem(SETTINGS_SECTION_INTENT_KEY);
    if (raw !== null) {
      window.sessionStorage.removeItem(SETTINGS_SECTION_INTENT_KEY);
    }

    if (raw === "skills") {
      // The old Skills used a plural id; migrate to the current standalone skill section.
      return "skill";
    }
    if (raw && isSettingsSectionId(raw)) {
      return resolveSettingsSection(raw, fallbackSection);
    }
  } catch {
    // Ignore browser storage exceptions; the main flow is unaffected.
  }

  return fallbackSection;
}

function setPendingPluginTab(tab: SettingsPluginTabTarget): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(SETTINGS_PLUGIN_TAB_INTENT_KEY, tab);
  } catch {
    // Ignore browser storage exceptions; opening the settings page is unaffected.
  }
}

export function consumePendingSettingsPluginTab(): SettingsPluginTabTarget | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.sessionStorage.getItem(SETTINGS_PLUGIN_TAB_INTENT_KEY);
    window.sessionStorage.removeItem(SETTINGS_PLUGIN_TAB_INTENT_KEY);
    return raw === "plugins" || raw === "mcps" || raw === "skills" ? raw : undefined;
  } catch {
    return undefined;
  }
}

export function consumePendingSettingsPluginOrigin(): SettingsPluginNavigationOrigin | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.sessionStorage.getItem(SETTINGS_PLUGIN_ORIGIN_INTENT_KEY);
    return raw === "plugin-store" ? raw : undefined;
  } catch {
    return undefined;
  }
}

export function consumePendingSettingsPluginScopeKey(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const raw = window.sessionStorage.getItem(SETTINGS_PLUGIN_SCOPE_KEY_INTENT_KEY);
    return raw?.trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Same as scopeKey: read at mount and cleaned after the mount completes, compatible with Strict Mode's double-executed initializer. */
export function consumePendingSettingsHookWorkspacePath(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return (
      window.sessionStorage.getItem(SETTINGS_HOOK_WORKSPACE_PATH_INTENT_KEY)?.trim() || undefined
    );
  } catch {
    return undefined;
  }
}

export function clearPendingSettingsHookWorkspacePath(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(SETTINGS_HOOK_WORKSPACE_PATH_INTENT_KEY);
  } catch {
    // Ignore browser storage exceptions; the main flow is unaffected.
  }
}

export function clearPendingSettingsPluginScopeKey(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(SETTINGS_PLUGIN_SCOPE_KEY_INTENT_KEY);
  } catch {
    // Ignore browser storage exceptions; the main flow is unaffected.
  }
}

export function clearPendingSettingsPluginOrigin(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(SETTINGS_PLUGIN_ORIGIN_INTENT_KEY);
  } catch {
    // Ignore browser storage exceptions; opening the settings page is unaffected.
  }
}

export function consumePendingSettingsUsageTab(): SettingsUsageTabTarget | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }

  try {
    const raw = window.sessionStorage.getItem(SETTINGS_USAGE_TAB_INTENT_KEY);
    if (raw !== null) {
      window.sessionStorage.removeItem(SETTINGS_USAGE_TAB_INTENT_KEY);
    }
    return raw === "app" || raw === "codingPlan" ? raw : undefined;
  } catch {
    // Ignore browser storage exceptions; the main flow is unaffected.
    return undefined;
  }
}

export function consumePendingSettingsModelProviderTarget():
  | SettingsModelProviderTarget
  | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }

  try {
    const providerId = window.sessionStorage.getItem(SETTINGS_MODEL_PROVIDER_ID_INTENT_KEY);
    window.sessionStorage.removeItem(SETTINGS_MODEL_PROVIDER_ID_INTENT_KEY);
    if (!providerId?.trim()) {
      return undefined;
    }
    return {
      providerId: providerId.trim(),
    };
  } catch {
    // Ignore browser storage exceptions; the main flow is unaffected.
    return undefined;
  }
}

export function shouldFallbackSettingsUsageTabToApp({
  activeTab,
  checkingCodingPlanTab,
  loadingModelProviders,
  showCodingPlanTab,
}: {
  activeTab: SettingsUsageTabTarget;
  checkingCodingPlanTab: boolean;
  loadingModelProviders: boolean;
  showCodingPlanTab: boolean;
}): boolean {
  // A Coding Plan jump intent may land before the provider/entitlement data finishes loading.
  // Fall back to App Usage only after loading is confirmed done and there is still no valid plan, so a "more" click is not flipped back to the default tab by the first frame.
  return (
    activeTab === "codingPlan" &&
    !showCodingPlanTab &&
    !loadingModelProviders &&
    !checkingCodingPlanTab
  );
}

export function addPendingSettingsSectionListener(
  listener: (section: SettingsSectionId, detail?: SettingsSectionIntentEventDetail) => void,
): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }

  const handleIntent = (event: Event) => {
    const detail = (event as CustomEvent<SettingsSectionIntentEventDetail>).detail;
    if (detail?.section && isSettingsSectionId(detail.section)) {
      // When the settings page is already open, the event has already carried this jump intent.
      // Here sessionStorage is cleared in sync, so after the user then switches to another section and exits,
      // the next mount is not overridden by a stale pending intent over the "last stayed section".
      clearPendingSettingsSectionIntent();
      listener(detail.section, detail);
    }
  };

  window.addEventListener(SETTINGS_SECTION_INTENT_EVENT, handleIntent);
  return () => {
    window.removeEventListener(SETTINGS_SECTION_INTENT_EVENT, handleIntent);
  };
}

/** The settings page consumes the section first, then the card target; an already-mounted page receives the same navigation event directly. */
export function consumePendingSettingsSourceServerId(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    const id = window.sessionStorage.getItem(SETTINGS_SOURCE_SERVER_ID_INTENT_KEY);
    window.sessionStorage.removeItem(SETTINGS_SOURCE_SERVER_ID_INTENT_KEY);
    return id?.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function consumePendingSettingsSourceServerDetails(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const details = window.sessionStorage.getItem(SETTINGS_SOURCE_SERVER_DETAILS_INTENT_KEY);
    window.sessionStorage.removeItem(SETTINGS_SOURCE_SERVER_DETAILS_INTENT_KEY);
    return details === "true";
  } catch {
    return false;
  }
}
