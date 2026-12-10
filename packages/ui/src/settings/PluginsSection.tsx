import {
  SettingsScopeDeviceProvider,
  SettingsScopeBlockedNotice,
  resolveSettingsScopeBlock,
  useSettingsScope,
} from "@/settings-scope/index.js";
/* eslint-disable max-lines -- The shared capability shell aggregates Scope, and hosts the Plugin tabs and the standalone Commands entry. */
import { PluginAddMenu } from "@/conversation-workspace-target/PluginAddMenu.js";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Monitor, Plus, UploadCloud } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { invalidateDeferredDraftSessionForRuntimeChange } from "@/lib/sparkDraftSkillInvalidation.js";
import { useConfirmExtensionEnable } from "@/extension-slots/index.js";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { TID_PLUGIN_STORE_BROWSE } from "@spark/shared/test-ids";
import type { SparkPluginInfo, SparkPluginScope, SparkPluginUserConfigOption } from "@spark/shared";
import type { CreateTaskRequest } from "@/app-shell/types.js";
import type { IServiceAccessor } from "@spark/services";
import { useConfigWorkspaceServicesResolution as useWorkspaceServicesResolution } from "@/workspace-config-catalog/index.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { McpSettingsSection } from "@/settings/McpSettingsSection.js";
import { SkillsSection } from "@/settings/SkillsSection.js";
import { CommandsSection } from "@/settings/CommandsSection.js";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { SettingsResourceHeaderActions } from "@/settings/SettingsResourceHeaderActions.js";
import { PluginUninstallConfirmDialog } from "@/settings/PluginUninstallConfirmDialog.js";
import { PluginInstallEmptyState, PluginLoadingState } from "@/settings/PluginInstallEmptyState.js";
import {
  PluginDetailRow,
  PluginHookDetails,
  PluginWarningList,
} from "@/settings/InstalledPluginManagement.js";
import { PluginConfigControls } from "@/settings/PluginConfigControls.js";
import {
  PluginStoreAdvancedSection,
  PluginStoreDetailView,
} from "@/settings/PluginStoreDetailView.js";
import {
  PluginStoreCard,
  PluginUpdateAllButton,
  type PluginStoreActions,
} from "@/settings/PluginStoreCard.js";
import { SettingsBreadcrumbReporter } from "@/settings/SettingsHeaderBreadcrumb.js";
import {
  buildPluginConfigPatch,
  type PluginOptionDraftValue,
} from "@/settings/pluginConfigPatch.js";
import {
  buildPluginStoreTryMention,
  buildPluginStoreTryPrompt,
} from "@/settings/pluginStoreTryPrompt.js";
import { usePluginUninstall } from "@/settings/usePluginUninstall.js";
import {
  buildStoreItems,
  type StorePluginItem,
  resolveManagedPluginDisplay,
  needsPluginUpdate,
  resolvePluginDisplayName,
  updatePluginsSerially,
} from "@/settings/pluginStoreListing.js";
import { useScopedPluginManagementStore } from "@/store/pluginManagementStore.js";
import { useTabStore } from "@/store/TabStoreProvider.js";
import type { ConfigWorkspaceTarget } from "@/workspace-config-catalog/index.js";
import {
  filterPluginsByQuery,
  partitionPluginsForSettings,
  selectBuiltInPlugins,
  selectPluginsForScope,
} from "@/settings/pluginCapabilityProjection.js";
import {
  isComputerUseRemoteOrLinux,
  matchesComputerUseSearch,
  resolveComputerUseAvailability,
} from "@/settings/computerUseAvailability.js";
import { PluginScopeMenu, getPluginWorkspaceKey } from "@/settings/PluginScopeMenu.js";
import {
  formatRemoteSyncTargetLabel,
  shouldShowRemoteSyncActions,
  useSettingsDataSyncEntry,
} from "@/data-sync/index.js";

type PluginTabTarget = "plugins" | "mcps" | "skills" | "commands";
type PluginTab = Exclude<PluginTabTarget, "commands">;

function normalizePluginTab(tab: PluginTabTarget): PluginTab {
  return tab === "commands" ? "plugins" : tab;
}

function getPluginTabCountClass(tab: PluginTabTarget, selectedTab: PluginTabTarget): string {
  return tab === selectedTab
    ? "text-ui-sm text-foreground-subtle"
    : "text-ui-sm text-foreground-subtlest";
}

type PluginScope =
  | { kind: "user"; key: "user" }
  | { kind: "workspace"; key: string; tab: ConfigWorkspaceTarget };

interface PluginsSectionProps {
  onScopeChange?: (scopeKey: string) => void;
  onOpenUi?: (
    item: StorePluginItem,
    target: ConfigWorkspaceTarget | null,
    enable?: () => Promise<boolean>,
  ) => void;
  isDesktop?: boolean;
  isMacDesktop?: boolean;
  isWindowsDesktop?: boolean;
  isWebRemoteControl?: boolean;
  initialTab?: PluginTabTarget;
  initialScopeKey?: string;
  mode?: "plugin" | "market" | "mcp" | "skill" | "command";
  workspacePath?: string | null;
  workspaceIdentity?: string;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  onOpenPluginStore: (returnScopeKey?: string, intent?: "add-marketplace") => void;
  showMarketplaceBreadcrumb?: boolean;
}

function workspaceKey(tab: ConfigWorkspaceTarget): string {
  return getPluginWorkspaceKey(tab);
}

function PluginList({
  inMarketplace = false,
  onOpenUi,
  target,
  configScope,
  searchQuery,
  isDesktop,
  isMacDesktop,
  isWindowsDesktop,
  isWebRemoteControl,
  onAdd,
  onCreateTask,
  onDetailOpenChange,
  onOpenPluginStore,
  showMarketplaceBreadcrumb = false,
  onVisibleCountChange,
  dataSyncSourceServerId,
  unscopedServices,
  cacheAuthorityKey,
}: {
  inMarketplace?: boolean;
  onOpenUi?: PluginsSectionProps["onOpenUi"];
  target: ConfigWorkspaceTarget | null;
  configScope: SparkPluginScope;
  searchQuery: string;
  isDesktop: boolean;
  isMacDesktop: boolean;
  isWindowsDesktop: boolean;
  isWebRemoteControl: boolean;
  onAdd?: () => void;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  onDetailOpenChange?: (open: boolean) => void;
  onOpenPluginStore: (returnScopeKey?: string, intent?: "add-marketplace") => void;
  showMarketplaceBreadcrumb?: boolean;
  onVisibleCountChange?: (count: number) => void;
  /** The device when Scope selects the "User" of an online remote device; the sync button shows only then. */
  dataSyncSourceServerId?: string | null;
  unscopedServices?: IServiceAccessor;
  cacheAuthorityKey?: string;
}) {
  const { intl, locale } = useSparkIntl();
  // "User" has its service given explicitly by Scope (local base / remote source-settings), and the Host is not inferred from the path:
  // a local project path may equal a remote tab path, and inference would route the local "User" to the remote.
  const targetServiceResolution = useWorkspaceServicesResolution(
    target?.workspacePath,
    target?.remoteSessionId,
    target?.workspaceIdentity,
    target?.remoteTarget,
    { unscopedServices, forceUnscoped: Boolean(cacheAuthorityKey || unscopedServices) },
  );
  // Scope can select a non-active workspace, and if services were still taken from the current ServiceProvider,
  // B's path would be sent to A's host. Plugin reads and writes must share the same service resolution result as the Scope target.
  const { pluginManagementService } = targetServiceResolution.services;
  const usePluginManagementStore = useScopedPluginManagementStore(pluginManagementService);
  const plugins = usePluginManagementStore((state) => state.plugins);
  const installedPlugins = usePluginManagementStore((state) => state.installedPlugins);
  const marketplaces = usePluginManagementStore((state) => state.marketplaces);
  const marketplaceAvailabilityKnown = usePluginManagementStore(
    (state) => state.marketplaceAvailabilityKnown,
  );
  const availablePlugins = usePluginManagementStore((state) => state.availablePlugins);
  const restorableBuiltins = usePluginManagementStore((state) => state.restorableBuiltins);
  const loading = usePluginManagementStore((state) => state.loading);
  const pluginDiagnostics = usePluginManagementStore((state) => state.diagnostics);
  const currentWorkspacePath = usePluginManagementStore((state) => state.workspacePath);
  const currentWorkspaceIdentity = usePluginManagementStore((state) => state.workspaceIdentity);
  const initialize = usePluginManagementStore((state) => state.initialize);
  const setEnabled = usePluginManagementStore((state) => state.setEnabled);
  const trustWorkspacePlugin = usePluginManagementStore((state) => state.trustWorkspacePlugin);
  const updatePlugin = usePluginManagementStore((state) => state.updatePlugin);
  const configurePlugin = usePluginManagementStore((state) => state.configurePlugin);
  const currentAuthorityKey = usePluginManagementStore((state) => state.authorityKey);
  const currentConfigScope = usePluginManagementStore((state) => state.configScope);
  const resetPluginConfig = usePluginManagementStore((state) => state.resetPluginConfig);
  const togglingPluginId = usePluginManagementStore((state) => state.togglingPluginId);
  const activeOperations = usePluginManagementStore((state) => state.activeOperations);
  const [selectedPluginId, setSelectedPluginId] = useState<string | null>(null);
  const [pluginOptionsDrafts, setPluginOptionsDrafts] = useState<
    Record<string, Record<string, PluginOptionDraftValue>>
  >({});
  // After the settings page refactor only the Plugin management list was kept, and the remote sync entry of the old plugin page was missed.
  // The sync target must follow the target services of the current Scope, and must not fall back to the host of the active workspace.
  const connectedRemoteSyncTarget =
    targetServiceResolution.rpcReady &&
    shouldShowRemoteSyncActions({
      remoteSessionId: target?.remoteSessionId,
      remoteTarget: target?.remoteTarget,
      isWebRemoteControl,
    }) &&
    target?.workspacePath
      ? target.remoteTarget
      : null;
  // During the settings page refactor only the plugin remote sync action was migrated, and the current remote workspace hint was missed,
  // so the user cannot confirm which remote target the plugin list actually corresponds to.
  const remotePluginSyncTargetLabel = connectedRemoteSyncTarget
    ? formatRemoteSyncTargetLabel(connectedRemoteSyncTarget, target?.workspacePath ?? "")
    : "";
  const targetKey = target ? workspaceKey(target) : "";
  const storeKey = currentWorkspaceIdentity?.trim() || currentWorkspacePath || "";
  const storeMatchesTarget =
    storeKey === targetKey &&
    currentAuthorityKey === (cacheAuthorityKey?.trim() || null) &&
    currentConfigScope === configScope;
  const storeItemById = useMemo(
    () =>
      new Map(
        buildStoreItems({
          marketplaces,
          marketplaceAvailabilityKnown,
          availablePlugins,
          installedPlugins,
          plugins,
          restorableBuiltins,
        }).map((item) => [item.id, item]),
      ),
    [
      availablePlugins,
      installedPlugins,
      marketplaceAvailabilityKnown,
      marketplaces,
      plugins,
      restorableBuiltins,
    ],
  );
  const visiblePlugins = useMemo(() => {
    if (!storeMatchesTarget) return [];
    return filterPluginsByQuery(
      selectPluginsForScope(plugins, installedPlugins, configScope),
      searchQuery,
      storeItemById,
      locale,
    );
  }, [
    configScope,
    installedPlugins,
    locale,
    plugins,
    searchQuery,
    storeItemById,
    storeMatchesTarget,
  ]);
  const scopedPlugins = useMemo(
    () => (storeMatchesTarget ? selectPluginsForScope(plugins, installedPlugins, configScope) : []),
    [configScope, installedPlugins, plugins, storeMatchesTarget],
  );
  const builtInPluginIds = useMemo(
    () => new Set(selectBuiltInPlugins(plugins, installedPlugins).map((plugin) => plugin.id)),
    [installedPlugins, plugins],
  );
  const visiblePluginGroups = useMemo(
    () => partitionPluginsForSettings(visiblePlugins, builtInPluginIds),
    [builtInPluginIds, visiblePlugins],
  );
  const scopedPluginGroups = useMemo(
    () => partitionPluginsForSettings(scopedPlugins, builtInPluginIds),
    [builtInPluginIds, scopedPlugins],
  );
  const visibleBuiltInPlugins = visiblePluginGroups.builtIn;
  const visibleInstalledPlugins = visiblePluginGroups.installed;
  const installedPluginCount = scopedPluginGroups.installed.length;
  const computerUseAvailability = resolveComputerUseAvailability({
    isDesktop,
    isMacDesktop,
    isWindowsDesktop,
    remoteSessionId: target?.remoteSessionId,
    remoteTarget: target?.remoteTarget,
    workspaceIdentity: target?.workspaceIdentity,
  });
  const showUnavailableComputerUse = Boolean(
    configScope === "user" &&
    target &&
    !loading &&
    isComputerUseRemoteOrLinux(computerUseAvailability) &&
    matchesComputerUseSearch(searchQuery),
  );
  const hasEmptySearchResult = Boolean(
    target &&
    !loading &&
    searchQuery.trim() &&
    visibleInstalledPlugins.length === 0 &&
    visibleBuiltInPlugins.length === 0 &&
    !showUnavailableComputerUse,
  );
  const hideInstalledGroup = Boolean(searchQuery.trim() && visibleInstalledPlugins.length === 0);
  useEffect(() => {
    onVisibleCountChange?.(visibleInstalledPlugins.length + visibleBuiltInPlugins.length);
  }, [onVisibleCountChange, visibleBuiltInPlugins.length, visibleInstalledPlugins.length]);
  const refreshAfterPluginChange = useCallback(async () => {
    if (!target || !targetServiceResolution.rpcReady) return;
    await initialize({
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
      authorityKey: cacheAuthorityKey,
      configScope,
      pluginService: pluginManagementService,
    });
  }, [
    initialize,
    cacheAuthorityKey,
    configScope,
    pluginManagementService,
    target,
    targetServiceResolution.rpcReady,
  ]);
  // The sync button opens the plugin category of the data sync dialog; the settings page entry passes no workspace mapping. After the push, refresh this page's plugin list.
  const dataSync = useSettingsDataSyncEntry({
    category: "plugins",
    sourceServerId: dataSyncSourceServerId,
    onPushFinished: refreshAfterPluginChange,
  });
  // Enable confirmation (docs/plugins/extension-host.md §17.7): look only at enablement in the local user layer. Extensions recognize only the user layer (§13),
  // and plugins of a remote target do not run in the local extension process. Whether confirmation is needed is decided by the Window Host (an existing extension holds session permissions
  // and this plugin carries extension code).
  const confirmExtensionEnable = useConfirmExtensionEnable();
  const extensionEnableApplies =
    configScope === "user" && !target?.remoteTarget && !target?.remoteSessionId;
  const confirmEnable = useCallback(
    (pluginId: string, pluginLabel: string) =>
      extensionEnableApplies
        ? confirmExtensionEnable(pluginId, pluginLabel)
        : Promise.resolve(true),
    [confirmExtensionEnable, extensionEnableApplies],
  );
  const handleSetEnabled = useCallback(
    async (pluginId: string, enabled: boolean) => {
      const plugin = plugins.find((candidate) => candidate.id === pluginId);
      const pluginLabel = plugin
        ? resolveManagedPluginDisplay(plugin, storeItemById.get(plugin.id), locale).name
        : pluginId;
      if (enabled && !(await confirmEnable(pluginId, pluginLabel))) return;
      const succeeded = await setEnabled(pluginId, enabled, pluginManagementService, configScope);
      if (!succeeded) {
        toast(
          usePluginManagementStore.getState().error ??
            intl.formatMessage({ id: "settings.plugins.toggle.failed" }, { plugin: pluginLabel }),
          { variant: "warning" },
        );
        return;
      }
      const messageId =
        configScope === "workspace"
          ? enabled
            ? "settings.plugins.toggle.workspaceEnabled"
            : "settings.plugins.toggle.workspaceDisabled"
          : enabled
            ? "settings.plugins.toggle.enabled"
            : "settings.plugins.toggle.disabled";
      toast(intl.formatMessage({ id: messageId }, { plugin: pluginLabel }));
    },
    [
      configScope,
      confirmEnable,
      intl,
      locale,
      pluginManagementService,
      plugins,
      setEnabled,
      storeItemById,
    ],
  );
  const handleTrustWorkspacePlugin = useCallback(
    async (pluginId: string) => {
      const plugin = plugins.find((candidate) => candidate.id === pluginId);
      const pluginLabel = plugin
        ? resolveManagedPluginDisplay(plugin, storeItemById.get(plugin.id), locale).name
        : pluginId;
      const outcome = await trustWorkspacePlugin(pluginId, pluginManagementService);
      if (outcome === "accepted") {
        // The pre-warmed draft loaded the plugin set before trust; after invalidation, the next new session rediscovers plugins under the new trust.
        await invalidateDeferredDraftSessionForRuntimeChange({
          logScope: "plugins",
          reason: "workspace-plugin-trusted",
          workspacePath: target?.workspacePath,
          workspaceIdentity: target?.workspaceIdentity,
        });
      }
      toast(
        intl.formatMessage(
          {
            id:
              outcome === "accepted"
                ? "settings.plugins.workspaceTrust.trusted"
                : outcome === "declaration_changed"
                  ? "settings.plugins.workspaceTrust.changed"
                  : "settings.plugins.workspaceTrust.failed",
          },
          { plugin: pluginLabel },
        ),
        outcome === "accepted" ? undefined : { variant: "warning" },
      );
    },
    [intl, locale, pluginManagementService, plugins, storeItemById, target, trustWorkspacePlugin],
  );
  const handleResetPluginConfig = useCallback(
    async (pluginId: string) => {
      const plugin = plugins.find((candidate) => candidate.id === pluginId);
      const pluginLabel = plugin
        ? resolveManagedPluginDisplay(plugin, storeItemById.get(plugin.id), locale).name
        : pluginId;
      const restored = await resetPluginConfig(pluginId, pluginManagementService, "workspace");
      if (!restored) {
        toast(
          usePluginManagementStore.getState().error ??
            intl.formatMessage({ id: "settings.plugins.toggle.failed" }, { plugin: pluginLabel }),
          { variant: "warning" },
        );
        return;
      }
      toast(intl.formatMessage({ id: "settings.plugins.scope.restored" }, { plugin: pluginLabel }));
    },
    [intl, locale, pluginManagementService, plugins, resetPluginConfig, storeItemById],
  );
  const uninstall = usePluginUninstall({
    store: usePluginManagementStore,
    pluginService: pluginManagementService,
    installedPlugins,
    plugins,
    activeOperations,
    onAfterUninstall: refreshAfterPluginChange,
  });
  const handleUpdatePlugin = useCallback(
    async (pluginId: string) => {
      await updatePlugin(pluginId, pluginManagementService);
      if (usePluginManagementStore.getState().error) return;
      await refreshAfterPluginChange();
    },
    [pluginManagementService, refreshAfterPluginChange, updatePlugin],
  );
  const [updatingAll, setUpdatingAll] = useState(false);
  const updateAllAbortRef = useRef<AbortController | null>(null);
  // After service replacement the fields of the old store do not change; when a new context is committed or on uninstall, the old batch is permanently invalidated, to keep it from writing to the old target.
  useLayoutEffect(
    () => () => updateAllAbortRef.current?.abort(),
    [
      usePluginManagementStore,
      targetKey,
      cacheAuthorityKey,
      configScope,
      targetServiceResolution.rpcReady,
    ],
  );
  // "Update all" follows the same display order as the installed and built-in groups, and is unaffected by search filtering.
  const updateAllItems = useMemo(
    () =>
      [...scopedPluginGroups.installed, ...scopedPluginGroups.builtIn].flatMap((plugin) => {
        const item = storeItemById.get(plugin.id);
        return item ? [item] : [];
      }),
    [scopedPluginGroups, storeItemById],
  );
  const handleUpdateAll = useCallback(
    async (pluginIds: string[]) => {
      // When Scope is switched during a batch, the store is re-initialized by the new Scope; the store context at click time is authoritative,
      // and any change aborts. refreshAfterPluginChange is no longer called at the end: each updatePlugin has already reloaded by the current context,
      // and re-initializing from an old closure would write the store back to the old Scope, leaving the list empty.
      const contextKey = (state: ReturnType<typeof usePluginManagementStore.getState>) =>
        [state.workspacePath, state.workspaceIdentity, state.authorityKey, state.configScope].join(
          "\0",
        );
      const startKey = contextKey(usePluginManagementStore.getState());
      const batch = new AbortController();
      updateAllAbortRef.current = batch;
      setUpdatingAll(true);
      try {
        const { succeeded, failed, aborted } = await updatePluginsSerially(
          pluginIds,
          (pluginId) => updatePlugin(pluginId, pluginManagementService),
          {
            isCurrent: () =>
              !batch.signal.aborted && contextKey(usePluginManagementStore.getState()) === startKey,
            // Plugins already updated or being updated inline no longer call plugins/update again.
            needsUpdate: (pluginId) =>
              needsPluginUpdate(usePluginManagementStore.getState(), pluginId),
          },
        );
        if (aborted) {
          toast(
            intl.formatMessage(
              { id: "settings.plugins.updateAll.aborted" },
              { count: String(succeeded.length) },
            ),
          );
          return;
        }
        toast(
          failed.length === 0
            ? intl.formatMessage(
                { id: "settings.plugins.updateAll.done" },
                { count: String(succeeded.length) },
              )
            : intl.formatMessage(
                { id: "settings.plugins.updateAll.partial" },
                {
                  succeeded: String(succeeded.length),
                  failed: String(failed.length),
                  plugins: failed
                    .map((pluginId) =>
                      resolvePluginDisplayName(
                        storeItemById.get(pluginId) ?? { name: pluginId },
                        locale,
                      ),
                    )
                    .join(", "),
                },
              ),
          failed.length === 0 ? undefined : { variant: "warning" },
        );
      } finally {
        setUpdatingAll(false);
      }
    },
    [intl, locale, pluginManagementService, storeItemById, updatePlugin, usePluginManagementStore],
  );
  const selectedPlugin = plugins.find((plugin) => plugin.id === selectedPluginId) ?? null;
  // The plugin's own warning diagnostics (such as an empty scan of a declared skill path): shown in the detail advanced area, to avoid silent failure.
  const pluginWarningsForSelected = selectedPlugin
    ? pluginDiagnostics.filter(
        (diagnostic) =>
          diagnostic.pluginId === selectedPlugin.id && diagnostic.severity === "warning",
      )
    : [];
  const selectedStoreItem = selectedPluginId ? storeItemById.get(selectedPluginId) : undefined;
  const closeDetail = useCallback(() => {
    setSelectedPluginId(null);
    onDetailOpenChange?.(false);
  }, [onDetailOpenChange]);
  useEffect(() => {
    closeDetail();
  }, [closeDetail, targetKey]);
  useEffect(() => {
    if (selectedPluginId && !selectedPlugin) closeDetail();
  }, [closeDetail, selectedPlugin, selectedPluginId]);
  const setPluginOptionDraft = (
    pluginId: string,
    key: string,
    value: string | number | boolean,
  ) => {
    setPluginOptionsDrafts((current) => ({
      ...current,
      [pluginId]: { ...current[pluginId], [key]: value },
    }));
  };
  const getPluginOptionValue = (
    plugin: SparkPluginInfo,
    key: string,
    option: SparkPluginUserConfigOption,
  ): string | number | boolean => {
    const draft = pluginOptionsDrafts[plugin.id]?.[key];
    if (draft === null) return "";
    return (
      draft ??
      plugin.configuredOptions?.[key] ??
      option.default ??
      (option.type === "boolean" ? false : "")
    );
  };
  const savePluginOptions = async (plugin: SparkPluginInfo) => {
    const { options, clearOptionKeys } = buildPluginConfigPatch(
      plugin,
      pluginOptionsDrafts[plugin.id] ?? {},
    );
    // With no explicit change, do not write an empty Workspace config, to avoid a no-op save leaving a config footprint.
    if (Object.keys(options).length === 0 && clearOptionKeys.length === 0) return;
    const configured = await configurePlugin(
      plugin.id,
      options,
      pluginManagementService,
      configScope,
      clearOptionKeys,
    );
    // On save failure keep the user input and the intent to clear sensitive fields, so that the UI does not look committed after an RPC error.
    if (!configured) return;
    setPluginOptionsDrafts((current) => {
      const next = { ...current };
      delete next[plugin.id];
      return next;
    });
  };
  const actions: PluginStoreActions = useMemo(
    () => ({
      onOpenDetail: (pluginId) => {
        setSelectedPluginId(pluginId);
        onDetailOpenChange?.(true);
      },
      onOpenUi: onOpenUi
        ? (item) =>
            onOpenUi(
              item,
              target,
              item.info?.enabled
                ? undefined
                : async () =>
                    (await confirmEnable(item.id, resolvePluginDisplayName(item, locale))) &&
                    setEnabled(item.id, true, pluginManagementService, configScope),
            )
        : undefined,
      onInstall: () => onOpenPluginStore(),
      onUninstall: uninstall.requestUninstall,
      onSetEnabled: (pluginId, enabled) => void handleSetEnabled(pluginId, enabled),
      onResetConfig:
        configScope === "workspace"
          ? (pluginId) => void handleResetPluginConfig(pluginId)
          : undefined,
      onUpdate: (pluginId) => void handleUpdatePlugin(pluginId),
      // Project directory plugins appear only in the "Project" view, and trust is also offered only here.
      onTrustWorkspacePlugin:
        configScope === "workspace"
          ? (pluginId) => void handleTrustWorkspacePlugin(pluginId)
          : undefined,
      activeOperations,
      togglingPluginId,
    }),
    [
      configScope,
      handleResetPluginConfig,
      handleTrustWorkspacePlugin,
      handleSetEnabled,
      handleUpdatePlugin,
      onDetailOpenChange,
      onOpenPluginStore,
      activeOperations,
      togglingPluginId,
      uninstall.requestUninstall,
      onOpenUi,
      target,
      setEnabled,
      pluginManagementService,
      confirmEnable,
      locale,
    ],
  );
  useEffect(() => {
    if (!target || !targetServiceResolution.rpcReady) return;
    void initialize({
      workspacePath: target.workspacePath,
      workspaceIdentity: target.workspaceIdentity,
      authorityKey: cacheAuthorityKey,
      configScope,
      pluginService: pluginManagementService,
    });
  }, [
    initialize,
    cacheAuthorityKey,
    configScope,
    pluginManagementService,
    target,
    targetServiceResolution.rpcReady,
  ]);

  const renderPluginRows = (items: SparkPluginInfo[]) => (
    <div className="grid grid-cols-1 gap-y-1">
      {items.map((plugin) => (
        <div key={plugin.id} data-testid="plugin-settings-plugin-row" data-plugin-id={plugin.id}>
          {/* The marketplace card is shared, so an extra label row and icon size in the management list do not make row heights inconsistent between the two places. */}
          <PluginStoreCard
            management
            item={
              storeItemById.get(plugin.id) ?? {
                id: plugin.id,
                name: plugin.name,
                marketplace: "",
                installed: true,
                restorable: false,
                orphaned: false,
                info: plugin,
              }
            }
            actions={actions}
            locale={locale}
          />
        </div>
      ))}
    </div>
  );

  const renderUnavailableComputerUse = () => (
    <div className="overflow-hidden rounded-xl bg-surface">
      <div className="flex min-w-0 items-center gap-3 px-4 py-3 text-foreground-subtle">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-background text-foreground-subtle">
          <Monitor className="size-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-ui-base font-medium text-foreground">
            {intl.formatMessage({ id: "settings.computerUse.title" })}
          </div>
          <div className="mt-0.5 text-ui-sm text-foreground-subtle">
            {intl.formatMessage({
              id:
                computerUseAvailability.kind === "local-linux"
                  ? "settings.computerUse.unsupported.linuxDescription"
                  : "settings.computerUse.unsupported.remoteDescription",
            })}
          </div>
        </div>
        <span className="shrink-0 rounded-md bg-background px-2 py-1 text-ui-xs font-medium text-foreground-subtle">
          {intl.formatMessage({ id: "settings.computerUse.unsupported.badge" })}
        </span>
      </div>
    </div>
  );

  if (selectedPlugin && selectedStoreItem && targetServiceResolution.rpcReady) {
    const pluginBreadcrumbLabel = resolvePluginDisplayName(selectedStoreItem, locale);
    const pluginsBreadcrumbLabel = intl.formatMessage({ id: "settings.plugins.title" });
    // Plugin does not open a simplified dialog with only management fields: that would form two content models with the plugin store detail,
    // leaving the intro, Hero, example prompts and capability list missing. Here the authoritative store detail page is reused directly, injecting only the installed-state advanced config.
    return (
      <section className="space-y-5">
        <Button variant="ghost" data-testid="plugin-settings-detail-back" onClick={closeDetail}>
          {intl.formatMessage({ id: "common.back" })}
        </Button>
        {!inMarketplace ? (
          <SettingsBreadcrumbReporter
            items={
              showMarketplaceBreadcrumb
                ? [
                    { label: pluginsBreadcrumbLabel, onSelect: closeDetail },
                    { label: pluginBreadcrumbLabel },
                  ]
                : [{ label: pluginBreadcrumbLabel }]
            }
            onSectionSelect={showMarketplaceBreadcrumb ? onOpenPluginStore : closeDetail}
          />
        ) : null}
        <PluginStoreDetailView
          item={selectedStoreItem}
          actions={actions}
          onRetryDescribe={() => {}}
          onUsePrompt={(item, prompt) => {
            if (!onCreateTask) return;
            onCreateTask({
              initialPrompt: buildPluginStoreTryPrompt({
                item,
                locale,
                prompt,
              }),
              initialPromptMention: buildPluginStoreTryMention({
                item,
                locale,
              }),
            });
          }}
          advanced={
            selectedPlugin.packageStatus === "missing" ? undefined : (
              <PluginStoreAdvancedSection>
                {pluginWarningsForSelected.length > 0 ? (
                  <div>
                    <div className="mb-2 text-ui-xs font-medium text-foreground">
                      {intl.formatMessage({ id: "settings.plugins.detail.warnings" })}
                    </div>
                    <PluginWarningList warnings={pluginWarningsForSelected} />
                  </div>
                ) : null}
                <PluginDetailRow
                  label={intl.formatMessage({
                    id: "settings.plugins.detail.rootPath",
                  })}
                  value={selectedPlugin.rootPath}
                />
                {(selectedPlugin.hookDetails ?? []).length > 0 ? (
                  <PluginHookDetails hooks={selectedPlugin.hookDetails ?? []} />
                ) : null}
                <PluginConfigControls
                  getValue={getPluginOptionValue}
                  isOptionClearPending={(pluginId, key) =>
                    pluginOptionsDrafts[pluginId]?.[key] === null
                  }
                  onClearOption={(pluginId, key, clear) =>
                    setPluginOptionsDrafts((current) => {
                      const nextPluginDrafts = { ...current[pluginId] };
                      if (clear) nextPluginDrafts[key] = null;
                      else delete nextPluginDrafts[key];
                      return {
                        ...current,
                        [pluginId]: nextPluginDrafts,
                      };
                    })
                  }
                  onSave={(plugin) => void savePluginOptions(plugin)}
                  onSetDraft={setPluginOptionDraft}
                  activeOperations={activeOperations}
                  plugin={selectedPlugin}
                  scope={configScope}
                />
              </PluginStoreAdvancedSection>
            )
          }
        />
        <PluginUninstallConfirmDialog
          open={uninstall.pendingPlugin !== null}
          pluginName={
            uninstall.pendingPlugin
              ? resolvePluginDisplayName(
                  storeItemById.get(uninstall.pendingPlugin.id) ?? {
                    name: uninstall.pendingPlugin.name,
                  },
                  locale,
                )
              : ""
          }
          pending={uninstall.uninstalling}
          onCancel={uninstall.cancelUninstall}
          onConfirm={() => void uninstall.confirmUninstall()}
        />
      </section>
    );
  }

  return (
    <section className="space-y-6" aria-labelledby="plugin-installed-title">
      {hasEmptySearchResult ? (
        <EmptyState
          message={intl.formatMessage({
            id: "settings.plugin.plugins.empty",
          })}
        />
      ) : null}
      <div className={hideInstalledGroup ? "hidden" : "space-y-4"}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3
            id="plugin-installed-title"
            className="flex h-7 items-center gap-1.5 text-ui-base font-medium text-foreground"
          >
            {intl.formatMessage({ id: "settings.plugin.plugins.installed" })}
            <span className="text-ui-sm font-normal text-foreground-subtle">
              {visibleInstalledPlugins.length}
            </span>
          </h3>
          <div className="flex flex-wrap items-center gap-2">
            {dataSync.visible ? (
              <ControlHintTooltip
                title={intl.formatMessage({
                  id: "settings.plugins.remoteSync.open",
                })}
              >
                <Button
                  type="button"
                  variant="outline"
                  size="icon-md"
                  data-testid="data-sync-entry-plugins"
                  disabled={dataSync.disabled}
                  aria-label={intl.formatMessage({
                    id: "settings.plugins.remoteSync.open",
                  })}
                  onClick={dataSync.open}
                >
                  <UploadCloud className="size-3.5" aria-hidden="true" />
                </Button>
              </ControlHintTooltip>
            ) : null}
            <PluginUpdateAllButton
              items={updateAllItems}
              actions={actions}
              pending={updatingAll}
              onUpdateAll={(pluginIds) => void handleUpdateAll(pluginIds)}
            />
            <SettingsResourceHeaderActions onRefresh={() => void refreshAfterPluginChange()} />
            {configScope === "user" && onAdd ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  data-testid={TID_PLUGIN_STORE_BROWSE}
                  onClick={onAdd}
                >
                  {intl.formatMessage({ id: "chat.plugins.browseMarketplace" })}
                </Button>
                <PluginAddMenu
                  testId="plugin-settings-add"
                  onCreateTask={onCreateTask}
                  isWebRemoteControl={isWebRemoteControl}
                  onAddMarketplace={() => onOpenPluginStore(undefined, "add-marketplace")}
                />
              </>
            ) : null}
          </div>
        </div>
        {configScope === "workspace" && target ? (
          <div
            className="rounded-lg border border-border bg-card px-3 py-2 text-ui-sm text-foreground-subtle"
            data-testid="plugin-settings-workspace-scope-hint"
          >
            {intl.formatMessage({ id: "settings.plugins.scope.workspaceHint" })}
          </div>
        ) : null}
        {connectedRemoteSyncTarget ? (
          <div className="rounded-lg border border-border bg-card px-3 py-2 text-ui-base text-foreground-subtle">
            {intl.formatMessage(
              { id: "settings.plugins.remoteContext" },
              { target: remotePluginSyncTargetLabel },
            )}
          </div>
        ) : null}
        {!target ? (
          <EmptyState
            message={intl.formatMessage({
              id: "settings.plugin.noWorkspace",
            })}
          />
        ) : !targetServiceResolution.rpcReady ? (
          <PluginLoadingState label={intl.formatMessage({ id: "common.connecting" })} />
        ) : loading && visiblePlugins.length === 0 ? (
          <PluginLoadingState label={intl.formatMessage({ id: "common.loading" })} />
        ) : visibleInstalledPlugins.length > 0 ? (
          renderPluginRows(visibleInstalledPlugins)
        ) : installedPluginCount === 0 && !showUnavailableComputerUse ? (
          <PluginInstallEmptyState
            title={intl.formatMessage({
              id: "settings.plugin.plugins.emptyInstalledTitle",
            })}
            description={intl.formatMessage({
              id: "settings.plugin.plugins.emptyInstalledDescription",
            })}
            actions={
              onAdd ? (
                <Button type="button" variant="default" size="lg" onClick={onAdd}>
                  <Plus aria-hidden="true" data-icon="inline-start" />
                  {intl.formatMessage({
                    id: "chat.plugins.browseMarketplace",
                  })}
                </Button>
              ) : undefined
            }
          />
        ) : null}
      </div>
      {!hasEmptySearchResult && visibleBuiltInPlugins.length > 0 ? (
        <div className="space-y-4">
          <h3 className="flex h-7 items-center gap-1.5 text-ui-base font-medium text-foreground">
            {intl.formatMessage({ id: "settings.plugin.plugins.builtIn" })}
            <span className="text-ui-sm font-normal text-foreground-subtle">
              {visibleBuiltInPlugins.length}
            </span>
          </h3>
          {renderPluginRows(visibleBuiltInPlugins)}
        </div>
      ) : null}
      {showUnavailableComputerUse ? (
        <div className="space-y-4">
          <h3 className="flex h-7 items-center text-ui-base font-medium text-foreground">
            {intl.formatMessage({ id: "settings.computerUse.unsupported.group" })}
          </h3>
          {renderUnavailableComputerUse()}
        </div>
      ) : null}
      <PluginUninstallConfirmDialog
        open={uninstall.pendingPlugin !== null}
        pluginName={
          uninstall.pendingPlugin
            ? resolvePluginDisplayName(
                storeItemById.get(uninstall.pendingPlugin.id) ?? {
                  name: uninstall.pendingPlugin.name,
                },
                locale,
              )
            : ""
        }
        pending={uninstall.uninstalling}
        onCancel={uninstall.cancelUninstall}
        onConfirm={() => void uninstall.confirmUninstall()}
      />
      {dataSync.dialog}
    </section>
  );
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-ui-base text-foreground-subtle">
      {message}
    </div>
  );
}

export function PluginsSection({
  onScopeChange,
  onOpenUi,
  isDesktop = false,
  isMacDesktop = false,
  isWindowsDesktop = false,
  isWebRemoteControl = false,
  initialTab = "plugins",
  initialScopeKey,
  mode = "plugin",
  workspacePath,
  workspaceIdentity,
  onCreateTask,
  onOpenPluginStore,
  showMarketplaceBreadcrumb = false,
}: PluginsSectionProps) {
  const { intl } = useSparkIntl();
  const storeActiveWorkspacePath = useTabStore((state) => state.activeWorkspacePath);
  const storeActiveWorkspaceIdentity = useTabStore((state) => state.activeWorkspaceIdentity);
  const activeWorkspacePath = workspacePath ?? storeActiveWorkspacePath;
  const activeWorkspaceIdentity = workspaceIdentity ?? storeActiveWorkspaceIdentity ?? undefined;
  const handleScopeFallback = useCallback(() => {
    // The market return records a specific workspace identity; when the target is closed or disconnected,
    // silently selecting User would make the user think the Workspace config is still shown, so hint and switch explicitly.
    toast(intl.formatMessage({ id: "settings.plugin.scopeUnavailableFallback" }));
  }, [intl]);
  // Sole owner of Scope state: grouped by device, defaulting to the "User" of the device where the current workspace lives,
  // the remote "User" is read and written through that device's source-settings attachment, and fails closed when offline.
  const scope = useSettingsScope({
    workspacePath: activeWorkspacePath,
    workspaceIdentity: activeWorkspaceIdentity,
    initialScopeKey,
    onFallback: handleScopeFallback,
  });
  const selectedScopeKey = scope.selectedScopeKey;
  useEffect(() => {
    onScopeChange?.(selectedScopeKey);
  }, [onScopeChange, selectedScopeKey]);
  // Sections and forms see only the projects of the selected device; the in-device "User" is uniformly written as "user".
  const workspaceTabs = scope.deviceTargets;
  const localScopeKey = scope.toLocalScopeKey(selectedScopeKey);
  const userScope = scope.user;
  const userScopeTarget = userScope.status === "ready" ? userScope.target : null;
  const userScopeServices = userScope.status === "ready" ? userScope.unscopedServices : undefined;
  const userScopeAuthorityKey =
    userScope.status === "ready" ? userScope.cacheAuthorityKey : undefined;
  const fixedTab: PluginTabTarget | null =
    mode === "market"
      ? "plugins"
      : mode === "mcp"
        ? "mcps"
        : mode === "skill"
          ? "skills"
          : mode === "command"
            ? "commands"
            : null;
  const [interactiveTab, setInteractiveTab] = useState<PluginTab>(() =>
    normalizePluginTab(initialTab),
  );
  useEffect(() => setInteractiveTab(normalizePluginTab(initialTab)), [initialTab]);
  const selectedTab = fixedTab ?? interactiveTab;
  const [searchQueries, setSearchQueries] = useState<Record<PluginTabTarget, string>>({
    plugins: "",
    mcps: "",
    skills: "",
    commands: "",
  });
  const [capabilityCounts, setCapabilityCounts] = useState<Record<PluginTabTarget, number>>({
    plugins: 0,
    mcps: 0,
    skills: 0,
    commands: 0,
  });
  const [mcpEditorOpen, setMcpEditorOpen] = useState(false);
  const [skillDetailOpen, setSkillDetailOpen] = useState(false);
  const [mcpFormScopeKey, setMcpFormScopeKey] = useState<string | null>(null);
  const [pluginDetailOpen, setPluginDetailOpen] = useState(false);
  const [commandEditorOpen, setCommandEditorOpen] = useState(false);
  const [commandFormScopeKey, setCommandFormScopeKey] = useState<string | null>(null);
  const activeSearchQuery = searchQueries[selectedTab];
  const selectedScope: PluginScope = useMemo(() => {
    const resolution = scope.resolution;
    return resolution.status === "ready" && resolution.kind === "workspace"
      ? { kind: "workspace", key: resolution.key, tab: resolution.target }
      : { kind: "user", key: "user" };
  }, [scope.resolution]);
  // The plugin store acts on the Host of the current workspace; the entry is offered only when the "User" of the device where the current workspace lives is selected,
  // otherwise installing in the store would write to another device.
  const marketplaceAvailable = selectedScope.kind === "user" && scope.isActiveWorkspaceDevice;
  const openPluginStoreForSelectedScope = useCallback(
    (_returnScopeKey?: string, intent?: "add-marketplace") => {
      // Workspace is the config view of installed Plugins and offers no Marketplace entry; the market is responsible for the package/cache lifecycle
      // only in the User view.
      if (!marketplaceAvailable) return;
      onOpenPluginStore("user", intent);
    },
    [marketplaceAvailable, onOpenPluginStore],
  );
  const target = selectedScope.kind === "workspace" ? selectedScope.tab : userScopeTarget;
  const effectiveMcpScopeKey = mcpEditorOpen && mcpFormScopeKey ? mcpFormScopeKey : localScopeKey;
  const effectiveMcpWorkspace = workspaceTabs.find(
    (tab) => workspaceKey(tab) === effectiveMcpScopeKey,
  );
  // After the Workspace locked by the editor disconnects, falling back to preferredHost would send the save request to
  // another project. In the invalidating frame, first remove the write target, then the effect closes the editor, to avoid writing the config to the wrong place.
  const mcpEditorWorkspaceMissing = Boolean(
    mcpEditorOpen && mcpFormScopeKey && mcpFormScopeKey !== "user" && !effectiveMcpWorkspace,
  );
  const mcpTarget = mcpEditorWorkspaceMissing ? null : (effectiveMcpWorkspace ?? userScopeTarget);
  const effectiveCommandScopeKey =
    commandEditorOpen && commandFormScopeKey ? commandFormScopeKey : localScopeKey;
  const effectiveCommandWorkspace = workspaceTabs.find(
    (tab) => workspaceKey(tab) === effectiveCommandScopeKey,
  );
  const commandEditorWorkspaceMissing = Boolean(
    commandEditorOpen &&
    commandFormScopeKey &&
    commandFormScopeKey !== "user" &&
    !effectiveCommandWorkspace,
  );
  const commandTarget = commandEditorWorkspaceMissing
    ? null
    : (effectiveCommandWorkspace ?? userScopeTarget);

  useEffect(() => {
    if (!mcpEditorWorkspaceMissing) return;
    setMcpEditorOpen(false);
    setMcpFormScopeKey(null);
  }, [mcpEditorWorkspaceMissing]);

  useEffect(() => {
    if (!commandEditorWorkspaceMissing) return;
    setCommandEditorOpen(false);
    setCommandFormScopeKey(null);
  }, [commandEditorWorkspaceMissing]);

  const selectedTargetKey = target ? workspaceKey(target) : "";
  // When the selected device is offline or the attachment is not ready, render no list: reads and writes all fail with a hint, and no old snapshot is shown.
  const scopeBlocked = resolveSettingsScopeBlock(scope, selectedScope.kind === "user");
  const blockedNotice = scopeBlocked ? (
    <SettingsScopeBlockedNotice state={scopeBlocked} device={scope.device} />
  ) : null;

  const updatePluginCount = useCallback(
    (count: number) => {
      setCapabilityCounts((current) =>
        current.plugins === count ? current : { ...current, plugins: count },
      );
    },
    [selectedScope.key, selectedTargetKey],
  );
  const updateMcpCount = useCallback(
    (count: number) => {
      setCapabilityCounts((current) =>
        current.mcps === count ? current : { ...current, mcps: count },
      );
    },
    [selectedScope.key, selectedTargetKey],
  );
  const updateSkillCount = useCallback(
    (count: number) => {
      setCapabilityCounts((current) =>
        current.skills === count ? current : { ...current, skills: count },
      );
    },
    [selectedScope.key, selectedTargetKey],
  );
  const updateCommandCount = useCallback(
    (count: number) => {
      setCapabilityCounts((current) =>
        current.commands === count ? current : { ...current, commands: count },
      );
    },
    [selectedScope.key, selectedTargetKey],
  );
  const handleMcpEditorOpenChange = useCallback((open: boolean) => {
    setMcpEditorOpen(open);
    if (!open) setMcpFormScopeKey(null);
  }, []);

  return (
    <SettingsScopeDeviceProvider
      device={scope.device}
      userAvailable={scope.user.status !== "unavailable"}
    >
      <div className="space-y-6">
        {mode === "plugin" &&
        showMarketplaceBreadcrumb &&
        !pluginDetailOpen &&
        !mcpEditorOpen &&
        !skillDetailOpen ? (
          <SettingsBreadcrumbReporter
            items={[
              {
                label: intl.formatMessage({
                  id: "settings.plugins.title",
                }),
              },
            ]}
            onSectionSelect={openPluginStoreForSelectedScope}
          />
        ) : null}
        <Tabs
          value={selectedTab}
          onValueChange={(value) => {
            if (mode === "plugin") {
              setInteractiveTab(normalizePluginTab(value as PluginTabTarget));
            }
          }}
        >
          {!mcpEditorOpen && !pluginDetailOpen && !commandEditorOpen ? (
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                <PluginScopeMenu
                  align="start"
                  groups={scope.groups}
                  selectedScopeKey={selectedScopeKey}
                  selectedDevice={scope.device}
                  triggerTestId="plugin-settings-scope-trigger"
                  userOptionTestId="plugin-settings-scope-user-option"
                  workspaceOptionTestIdPrefix="plugin-settings-scope-option"
                  onScopeKeyChange={scope.setSelectedScopeKey}
                />
                <div className="hidden h-4 w-px bg-border sm:block" aria-hidden="true" />
                {mode === "plugin" ? (
                  <TabsList variant="line" className="h-7 max-w-full gap-1 overflow-x-auto p-0">
                    <TabsTrigger
                      value="plugins"
                      className="h-7 flex-none rounded-full px-3 hover:bg-hover data-active:!bg-selected data-active:hover:!bg-hover after:hidden"
                    >
                      {intl.formatMessage({
                        id: "settings.plugin.tab.plugins",
                      })}
                      <span className={getPluginTabCountClass("plugins", selectedTab)}>
                        {capabilityCounts.plugins}
                      </span>
                    </TabsTrigger>
                    <TabsTrigger
                      value="mcps"
                      className="h-7 flex-none rounded-full px-3 hover:bg-hover data-active:!bg-selected data-active:hover:!bg-hover after:hidden"
                    >
                      {intl.formatMessage({
                        id: "settings.plugin.tab.mcps",
                      })}
                      <span className={getPluginTabCountClass("mcps", selectedTab)}>
                        {capabilityCounts.mcps}
                      </span>
                    </TabsTrigger>
                    <TabsTrigger
                      value="skills"
                      className="h-7 flex-none rounded-full px-3 hover:bg-hover data-active:!bg-selected data-active:hover:!bg-hover after:hidden"
                    >
                      {intl.formatMessage({
                        id: "settings.plugin.tab.skills",
                      })}
                      <span className={getPluginTabCountClass("skills", selectedTab)}>
                        {capabilityCounts.skills}
                      </span>
                    </TabsTrigger>
                  </TabsList>
                ) : (
                  <div
                    data-independent-capability-count="true"
                    className="flex h-7 items-center gap-1 px-3 text-ui-base font-medium text-foreground"
                  >
                    <span>
                      {intl.formatMessage({
                        id:
                          mode === "market"
                            ? "settings.plugin.tab.plugins"
                            : mode === "mcp"
                              ? "settings.plugin.tab.mcps"
                              : mode === "skill"
                                ? "settings.plugin.tab.skills"
                                : "settings.plugin.tab.commands",
                      })}
                    </span>
                    <span className="text-ui-sm text-foreground-subtle">
                      {mode === "market"
                        ? capabilityCounts.plugins
                        : mode === "mcp"
                          ? capabilityCounts.mcps
                          : mode === "skill"
                            ? capabilityCounts.skills
                            : capabilityCounts.commands}
                    </span>
                  </div>
                )}
              </div>
              <SettingsSearchInput
                data-testid="plugin-settings-search"
                containerClassName="w-full sm:ml-auto sm:w-64"
                clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
                value={activeSearchQuery}
                onClear={() => {
                  setSearchQueries((current) => ({
                    ...current,
                    [selectedTab]: "",
                  }));
                }}
                onChange={(event) => {
                  const value = event.target.value;
                  setSearchQueries((current) => ({
                    ...current,
                    [selectedTab]: value,
                  }));
                }}
                placeholder={intl.formatMessage({
                  id:
                    selectedTab === "plugins"
                      ? "settings.plugin.plugins.searchPlaceholder"
                      : selectedTab === "mcps"
                        ? "settings.mcp.searchPlaceholder"
                        : selectedTab === "skills"
                          ? "settings.skills.searchPlaceholder"
                          : "settings.commands.searchPlaceholder",
                })}
              />
            </div>
          ) : null}
          {mode === "plugin" || mode === "market" ? (
            <TabsContent
              forceMount
              value="plugins"
              className={
                pluginDetailOpen
                  ? "data-[state=inactive]:hidden"
                  : "mt-6 data-[state=inactive]:hidden"
              }
            >
              {blockedNotice ?? (
                <PluginList
                  inMarketplace={mode === "market"}
                  onOpenUi={onOpenUi}
                  target={target}
                  configScope={selectedScope.kind === "user" ? "user" : "workspace"}
                  isDesktop={isDesktop}
                  isMacDesktop={isMacDesktop}
                  isWindowsDesktop={isWindowsDesktop}
                  isWebRemoteControl={isWebRemoteControl}
                  searchQuery={searchQueries.plugins}
                  onAdd={marketplaceAvailable ? openPluginStoreForSelectedScope : undefined}
                  onCreateTask={onCreateTask}
                  onDetailOpenChange={setPluginDetailOpen}
                  onOpenPluginStore={openPluginStoreForSelectedScope}
                  showMarketplaceBreadcrumb={showMarketplaceBreadcrumb}
                  onVisibleCountChange={updatePluginCount}
                  dataSyncSourceServerId={scope.syncSourceServerId}
                  unscopedServices={selectedScope.kind === "user" ? userScopeServices : undefined}
                  cacheAuthorityKey={
                    selectedScope.kind === "user" ? userScopeAuthorityKey : undefined
                  }
                />
              )}
            </TabsContent>
          ) : null}
          {mode === "plugin" || mode === "mcp" ? (
            <TabsContent
              forceMount
              value="mcps"
              className={
                mcpEditorOpen ? "data-[state=inactive]:hidden" : "mt-6 data-[state=inactive]:hidden"
              }
            >
              {blockedNotice ??
                (mcpTarget ? (
                  <McpSettingsSection
                    workspacePath={mcpTarget.workspacePath}
                    workspaceIdentity={mcpTarget.workspaceIdentity}
                    remoteSessionId={mcpTarget.remoteSessionId}
                    remoteTarget={mcpTarget.remoteTarget}
                    isWebRemoteControl={isWebRemoteControl}
                    scopeFilter={effectiveMcpScopeKey === "user" ? "user" : "workspace"}
                    parentScopeKey={localScopeKey}
                    workspaceTabs={workspaceTabs}
                    searchQuery={searchQueries.mcps}
                    onVisibleCountChange={updateMcpCount}
                    onEditorOpenChange={handleMcpEditorOpenChange}
                    onFormScopeKeyChange={setMcpFormScopeKey}
                    onOpenPluginStore={
                      marketplaceAvailable ? openPluginStoreForSelectedScope : undefined
                    }
                    showMarketplaceBreadcrumb={showMarketplaceBreadcrumb}
                    dataSyncSourceServerId={
                      effectiveMcpScopeKey === "user" ? scope.syncSourceServerId : null
                    }
                    unscopedServices={
                      effectiveMcpScopeKey === "user" ? userScopeServices : undefined
                    }
                    cacheAuthorityKey={
                      effectiveMcpScopeKey === "user" ? userScopeAuthorityKey : undefined
                    }
                  />
                ) : (
                  <EmptyState
                    message={intl.formatMessage({
                      id: "settings.plugin.noWorkspace",
                    })}
                  />
                ))}
            </TabsContent>
          ) : null}
          {mode === "plugin" || mode === "skill" ? (
            <TabsContent forceMount value="skills" className="mt-6 data-[state=inactive]:hidden">
              {blockedNotice ??
                (target ? (
                  <SkillsSection
                    workspacePath={target.workspacePath}
                    workspaceIdentity={target.workspaceIdentity}
                    remoteSessionId={target.remoteSessionId}
                    remoteTarget={target.remoteTarget}
                    isWebRemoteControl={isWebRemoteControl}
                    scopeFilter={selectedScope.kind === "user" ? "user" : "workspace"}
                    searchQuery={searchQueries.skills}
                    onCreateTask={onCreateTask}
                    onDetailOpenChange={setSkillDetailOpen}
                    onOpenPluginStore={
                      marketplaceAvailable ? openPluginStoreForSelectedScope : undefined
                    }
                    showMarketplaceBreadcrumb={showMarketplaceBreadcrumb}
                    reportDetailBreadcrumb={mode === "plugin"}
                    onVisibleCountChange={updateSkillCount}
                    dataSyncSourceServerId={scope.syncSourceServerId}
                    unscopedServices={selectedScope.kind === "user" ? userScopeServices : undefined}
                    cacheAuthorityKey={
                      selectedScope.kind === "user" ? userScopeAuthorityKey : undefined
                    }
                  />
                ) : (
                  <EmptyState
                    message={intl.formatMessage({
                      id: "settings.plugin.noWorkspace",
                    })}
                  />
                ))}
            </TabsContent>
          ) : null}
          {mode === "command" ? (
            <TabsContent
              forceMount
              value="commands"
              className={
                commandEditorOpen
                  ? "data-[state=inactive]:hidden"
                  : "mt-6 data-[state=inactive]:hidden"
              }
            >
              {blockedNotice ??
                (commandTarget ? (
                  <CommandsSection
                    workspacePath={commandTarget.workspacePath}
                    workspaceIdentity={commandTarget.workspaceIdentity}
                    scopeFilter={effectiveCommandScopeKey === "user" ? "user" : "workspace"}
                    parentScopeKey={localScopeKey}
                    workspaceTabs={workspaceTabs}
                    searchQuery={searchQueries.commands}
                    onVisibleCountChange={updateCommandCount}
                    onEditorOpenChange={setCommandEditorOpen}
                    onFormScopeKeyChange={setCommandFormScopeKey}
                    unscopedServices={
                      effectiveCommandScopeKey === "user" ? userScopeServices : undefined
                    }
                    cacheAuthorityKey={
                      effectiveCommandScopeKey === "user" ? userScopeAuthorityKey : undefined
                    }
                  />
                ) : (
                  <EmptyState
                    message={intl.formatMessage({
                      id: "settings.plugin.noWorkspace",
                    })}
                  />
                ))}
            </TabsContent>
          ) : null}
        </Tabs>
      </div>
    </SettingsScopeDeviceProvider>
  );
}
