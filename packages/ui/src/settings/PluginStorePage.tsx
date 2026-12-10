import type { DraftPluginUiOpenRequest } from "@/plugin-ui/contract.js";
import { withPluginTelemetry } from "@spark/services";
import { usePlatform } from "@/hooks/usePlatform.js";
import { reportAppTelemetryEvent } from "@/lib/appTelemetry.js";
/* eslint-disable max-lines -- The plugin store container uniformly orchestrates list/detail, the market source dialog, uninstall confirmation, try-jump and skill refresh wrap-up; maintaining it centrally keeps interaction consistent. */
import { PluginAddMenu } from "@/conversation-workspace-target/PluginAddMenu.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/store/tabStore.js";
import { marketingNavigation, finishMarketingNavigation } from "@/lib/marketingNavigation.js";
import { ArrowLeft, RefreshCw, Store } from "lucide-react";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { getWorkspaceKey } from "@/lib/workspaceKey.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useServices } from "@/hooks/useServices.js";
import { usePluginStoreOrder } from "@/hooks/usePluginStoreOrder.js";
import { useScopedPluginManagementStore } from "@/store/pluginManagementStore.js";
import { useMarketPluginUi } from "@/plugin-ui/index.js";
import { PluginsSection } from "@/settings/PluginsSection.js";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.js";
import { resolvePluginUiSurfaceTitle } from "@/plugin-ui/index.js";
import type { CreateTaskRequest } from "@/app-shell/types.js";
import { invalidateDeferredDraftSessionForSkillChange } from "@/lib/sparkDraftSkillInvalidation.js";
import { refreshSharedSkillStoreForWorkspace } from "@/lib/skillStoreRefresh.js";
import {
  PluginDetailRow,
  PluginHookDetails,
  PluginWarningList,
} from "@/settings/InstalledPluginManagement.js";
import { AddMarketplaceSourceDialog } from "@/settings/AddMarketplaceSourceDialog.js";
import { PluginStoreListView, type PluginStoreSegment } from "@/settings/PluginStoreListView.js";
import {
  PluginStoreAdvancedSection,
  PluginStoreDetailView,
} from "@/settings/PluginStoreDetailView.js";
import { PluginStoreSourcesDialog } from "@/settings/PluginStoreSourcesDialog.js";
import type { PluginStoreActions } from "@/settings/PluginStoreCard.js";
import {
  buildStoreItems,
  canUpdatePluginItem,
  hasInstallableUpdate,
  isPluginVisibleForLoginRegion,
  isStoreItemInstallBlocked,
  resolveItemDisplayName,
  resolvePluginLoginRegion,
  resolvePluginDisplayName,
  type PluginLoginRegion,
  type StorePluginItem,
} from "@/settings/pluginStoreListing.js";
import { SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID, isSparkCatalogOff } from "@spark/shared";
import { useOAuth } from "@/hooks/useOAuth.js";
import { useSparkStore } from "@/store/StoreProvider.js";
import { PluginUninstallConfirmDialog } from "@/settings/PluginUninstallConfirmDialog.js";
import { usePluginUninstall } from "@/settings/usePluginUninstall.js";
import { claimMarketplaceAutoRefresh } from "@/settings/officialMarketplaceAutoRefresh.js";
import { consumePluginStoreOpenTarget } from "@/lib/pluginStoreNavigation.js";
import { SettingsBreadcrumbReporter } from "@/settings/SettingsHeaderBreadcrumb.js";
import {
  buildPluginStoreTryMention,
  buildPluginStoreTryPrompt,
} from "@/settings/pluginStoreTryPrompt.js";

interface PluginStorePageProps {
  isDesktop?: boolean;
  isMacDesktop?: boolean;
  isWindowsDesktop?: boolean;
  isWebRemoteControl?: boolean;
  workspacePath?: string | null;
  workspaceIdentity?: string;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  sessionId?: string | null;
  remoteSessionId?: string | null;
  embedded?: boolean;
  paneId?: string;
  onOpenDraftUi?: (request: DraftPluginUiOpenRequest) => void;
  onBack?: () => void;
}

type PluginStoreView = "store" | "detail" | "manage";

export function PluginStorePage({
  isDesktop = false,
  isMacDesktop = false,
  isWindowsDesktop = false,
  isWebRemoteControl = false,
  workspacePath,
  workspaceIdentity,
  onCreateTask,
  sessionId,
  remoteSessionId,
  embedded = false,
  paneId,
  onOpenDraftUi,
  onBack,
}: PluginStorePageProps) {
  const platform = usePlatform();
  const { intl, locale } = useSparkIntl();
  const { order: storeOrder, refresh: refreshStoreOrder } = usePluginStoreOrder();
  const { pluginManagementService, skillsService } = useServices();
  const usePluginManagementStore = useScopedPluginManagementStore(pluginManagementService);
  // Market cards read and write the User layer; when the current project override is disabled and cannot be opened, guide to the current project view of plugin management to handle the override.
  const pluginUi = useMarketPluginUi({
    paneId,
    onOpenDraftUi,
    workspacePath,
    workspaceIdentity,
    sessionId,
    remoteSessionId,
    onManageWorkspacePlugins: workspacePath
      ? () => {
          setManagementScope(getWorkspaceKey(workspacePath, workspaceIdentity));
          setView("manage");
        }
      : undefined,
  });
  const [managementScope, setManagementScope] = useState("user");
  const plugins = usePluginManagementStore((state) => state.plugins);
  const pluginDiagnostics = usePluginManagementStore((state) => state.diagnostics);
  const marketplaces = usePluginManagementStore((state) => state.marketplaces);
  const marketplaceAvailabilityKnown = usePluginManagementStore(
    (state) => state.marketplaceAvailabilityKnown,
  );
  const availablePlugins = usePluginManagementStore((state) => state.availablePlugins);
  const installedPlugins = usePluginManagementStore((state) => state.installedPlugins);
  const restorableBuiltins = usePluginManagementStore((state) => state.restorableBuiltins);
  const loading = usePluginManagementStore((state) => state.loading);
  const loadedWorkspacePath = usePluginManagementStore((state) => state.workspacePath);
  const loadedWorkspaceIdentity = usePluginManagementStore((state) => state.workspaceIdentity);
  const error = usePluginManagementStore((state) => state.error);
  const activeOperations = usePluginManagementStore((state) => state.activeOperations);
  const describeCache = usePluginManagementStore((state) => state.describeCache);
  const initialize = usePluginManagementStore((state) => state.initialize);
  const updateMarketplace = usePluginManagementStore((state) => state.updateMarketplace);
  const addMarketplace = usePluginManagementStore((state) => state.addMarketplace);
  const removeMarketplace = usePluginManagementStore((state) => state.removeMarketplace);
  const installPlugin = usePluginManagementStore((state) => state.installPlugin);
  const describePlugin = usePluginManagementStore((state) => state.describePlugin);
  const updatePlugin = usePluginManagementStore((state) => state.updatePlugin);
  const restoreBuiltin = usePluginManagementStore((state) => state.restoreBuiltin);
  const setEnabled = usePluginManagementStore((state) => state.setEnabled);
  const togglingPluginId = usePluginManagementStore((state) => state.togglingPluginId);

  const [view, setView] = useState<PluginStoreView>("store");
  const operationService = useMemo(() => {
    const telemetry = {
      entry: embedded
        ? ("side_pane_market" as const)
        : view === "detail"
          ? ("store_detail" as const)
          : ("store_list" as const),
      client_kind: isWebRemoteControl ? ("mobile" as const) : ("desktop" as const),
    };
    return withPluginTelemetry(pluginManagementService, telemetry);
  }, [pluginManagementService, embedded, isWebRemoteControl, view]);

  const [detailPluginId, setDetailPluginId] = useState<string | null>(null);
  const [segment, setSegment] = useState<PluginStoreSegment>("public");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [addSourceOpen, setAddSourceOpen] = useState(false);
  const [addMarketplaceError, setAddMarketplaceError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // When returning to the list page, restore the scroll position from before entering the detail (the settings page main container scroll).
  const storeScrollTopRef = useRef(0);
  const [initialNavigationTarget] = useState(() =>
    embedded ? null : consumePluginStoreOpenTarget(),
  );
  const initialNavigationTargetRef = useRef(initialNavigationTarget);
  useEffect(() => {
    if (initialNavigationTarget?.intent === "add-marketplace") setAddSourceOpen(true);
  }, [initialNavigationTarget]);

  const normalizedWorkspaceIdentity = workspaceIdentity?.trim() || null;

  useEffect(() => {
    if (!workspacePath) {
      return;
    }
    // Bug root cause: market enable/disable used to write the current workspace override, but a conversation with "no project specified" uses a new draft directory each time,
    // so turning off applied only to the current draft, and a new conversation still inherited the global on. The market now reads and writes the same User-layer config,
    // and project overrides are maintained only in plugin management; if it still read the effective view, the switch would be bounced back on refresh when the project already has an override.
    void initialize({
      workspacePath,
      workspaceIdentity,
      configScope: "user",
      pluginService: pluginManagementService,
    });
  }, [initialize, pluginManagementService, workspaceIdentity, workspacePath]);

  // Catalog Auto-Refresh: only for the Spark official market. Refresh the CDN catalog every time the store page is entered,
  // otherwise newly listed plugins would be visible only after the user manually clicks refresh; throttled with a 10-minute window, with a placeholder at launch as debounce (no repeat on failed/in-flight),
  // see officialMarketplaceAutoRefresh for the criterion. State lives at module level rather than in a component ref, because every entry is a fresh mount.
  useEffect(() => {
    const official = marketplaces.find((item) => item.id === SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID);
    if (
      official &&
      !isSparkCatalogOff(marketplaces) &&
      claimMarketplaceAutoRefresh(SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID, official.lastUpdated)
    ) {
      void updateMarketplace(
        SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
        withPluginTelemetry(pluginManagementService, {
          trigger: "automatic",
          client_kind: isWebRemoteControl ? "mobile" : "desktop",
        }),
      );
    }
  }, [marketplaces, isWebRemoteControl, pluginManagementService, updateMarketplace]);

  const { region: loginRegion, pending: loginRegionPending } = usePluginLoginRegion();
  // Store browsing (segments, Featured, categories, UI zone, search, detail targeting) sees only the entries visible to the current login region;
  // installed entries are kept in isPluginVisibleForLoginRegion, and the manage-installed view uses its own full set and is unaffected.
  const items = useMemo(
    () =>
      buildStoreItems({
        marketplaces,
        marketplaceAvailabilityKnown,
        availablePlugins,
        installedPlugins,
        plugins,
        restorableBuiltins,
      }).filter((item) => isPluginVisibleForLoginRegion(item, loginRegion)),
    [
      availablePlugins,
      installedPlugins,
      loginRegion,
      marketplaceAvailabilityKnown,
      marketplaces,
      plugins,
      restorableBuiltins,
    ],
  );
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const detailItem = detailPluginId ? (itemById.get(detailPluginId) ?? null) : null;
  const marketingRequest = useStore(marketingNavigation, (state) => state.request);
  const isMarketingDestinationVisible = useOptionalTabStore((state) => {
    const tab = state.tabs.find((tab) => tab.id === state.activeTabId);
    return Boolean(
      tab &&
      isWorkspaceTab(tab) &&
      (tab.workspaceIdentity?.trim() || tab.workspacePath) ===
        (workspaceIdentity?.trim() || workspacePath),
    );
  });
  useEffect(() => {
    const root = rootRef.current;
    if (!root || view === "manage" || typeof IntersectionObserver === "undefined") return;
    let visible = false;
    const observer = new IntersectionObserver(([entry]) => {
      const next = Boolean(entry?.isIntersecting);
      if (next && !visible) {
        void reportAppTelemetryEvent(
          platform,
          {
            elementName: "plugin_discovery",
            eventRegion: "app",
            eventType: "view",
            eventExtraDetail: {
              schema_version: "1",
              action: view === "detail" ? "detail_view" : "store_view",
              entry: embedded
                ? "side_pane_market"
                : view === "detail"
                  ? "store_detail"
                  : "store_list",
              client_kind: isWebRemoteControl ? "mobile" : "desktop",
              ...(view === "detail" && detailPluginId ? { plugin_id: detailPluginId } : {}),
            },
          },
          "plugin-discovery",
        );
      }
      visible = next;
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [platform, view, detailPluginId, embedded, isWebRemoteControl]);
  useEffect(() => {
    if (embedded || marketingRequest?.target.page !== "plugin_marketplace") return;
    if (!isMarketingDestinationVisible) return;
    // While login info is being read, the targeted plugin is hidden but it cannot yet be concluded that the target plugin belongs to this region; do not judge for now,
    // and after the read ends locate against the filtered list, to avoid falsely reporting unavailable during the read or opening the detail of a hidden plugin.
    // A read failure no longer waits: after failure the region stays unknown until the next refresh, and if it kept waiting, the marketing jump would
    // hang until timeout, and not even an unlabeled plugin could be opened. On failure, handle directly by the filtered list (the targeted plugin is hidden,
    // so it reports unavailable; unlabeled plugins open as usual).
    if (loginRegionPending) return;
    const pluginId = marketingRequest.target.plugin_id;
    if (!workspacePath) {
      finishMarketingNavigation(marketingRequest.id, new Error("marketing_navigation_unavailable"));
      return;
    }
    if (
      loading ||
      loadedWorkspacePath !== workspacePath ||
      loadedWorkspaceIdentity !== normalizedWorkspaceIdentity
    )
      return;
    if (error || (pluginId && !itemById.has(pluginId))) {
      finishMarketingNavigation(marketingRequest.id, new Error("marketing_plugin_unavailable"));
    } else if (pluginId ? view === "detail" && detailPluginId === pluginId : view === "store") {
      finishMarketingNavigation(marketingRequest.id);
    } else {
      setDetailPluginId(pluginId ?? null);
      setView(pluginId ? "detail" : "store");
      setQuery("");
    }
  }, [
    embedded,
    marketingRequest,
    isMarketingDestinationVisible,
    loginRegionPending,
    workspacePath,
    loading,
    loadedWorkspacePath,
    loadedWorkspaceIdentity,
    normalizedWorkspaceIdentity,
    error,
    itemById,
    view,
    detailPluginId,
  ]);
  // The plugin's own warning diagnostics (such as an empty scan of a declared skill path): shown in the detail advanced area, to avoid silent failure.
  const detailPluginInfo = detailItem?.info;
  const detailPluginWarnings = detailPluginInfo
    ? pluginDiagnostics.filter(
        (diagnostic) =>
          diagnostic.pluginId === detailPluginInfo.id && diagnostic.severity === "warning",
      )
    : [];

  // Detail page data completion: entries without runtime info (uninstalled candidates) are described on demand, to get the component manifest + manifest fallback fields.
  useEffect(() => {
    if (view !== "detail" || !detailItem || detailItem.info) return;
    void describePlugin(
      detailItem.id,
      detailItem.name,
      detailItem.marketplace,
      pluginManagementService,
    );
  }, [describePlugin, detailItem, pluginManagementService, view]);

  // When the detail entry disappears (for example the restorable record is removed after uninstalling a restorable built-in), return to the list, to avoid an empty detail.
  useEffect(() => {
    if (view === "detail" && detailPluginId && !itemById.has(detailPluginId)) {
      setView("store");
      setDetailPluginId(null);
    }
  }, [detailPluginId, itemById, view]);

  const scrollContainer = (): HTMLElement | null => rootRef.current?.closest("main") ?? null;

  const openDetail = useCallback((pluginId: string) => {
    storeScrollTopRef.current =
      (rootRef.current?.closest("main") as HTMLElement | null)?.scrollTop ?? 0;
    setDetailPluginId(pluginId);
    setView("detail");
    requestAnimationFrame(() => {
      const main = rootRef.current?.closest("main");
      if (main) main.scrollTop = 0;
    });
  }, []);

  useEffect(() => {
    const target = initialNavigationTargetRef.current;
    if (
      !target?.pluginId ||
      loading ||
      loadedWorkspacePath !== workspacePath ||
      loadedWorkspaceIdentity !== normalizedWorkspaceIdentity
    ) {
      return;
    }
    initialNavigationTargetRef.current = null;
    if (itemById.has(target.pluginId)) {
      openDetail(target.pluginId);
      return;
    }
    // If the candidate still does not exist after refresh, keep the stable ID search, so the user sees an explicit empty result rather than an error detail.
    setView("store");
    setQuery(target.pluginId);
  }, [
    itemById,
    loadedWorkspaceIdentity,
    loadedWorkspacePath,
    loading,
    normalizedWorkspaceIdentity,
    openDetail,
    workspacePath,
  ]);

  const backToStore = useCallback(() => {
    setView("store");
    setDetailPluginId(null);
    requestAnimationFrame(() => {
      const main = scrollContainer();
      if (main) main.scrollTop = storeScrollTopRef.current;
    });
  }, []);

  // Top-bar refresh = a real network update: updateMarketplace(null) re-pulls all market manifests (including CDN and git sources,
  // the overview is reloaded after the operation completes internally), then a completion hint is given by the count of update badges. With only a local reload,
  // the user who clicked refresh would not see new CDN plugins (which does not match the spec "refresh -> update(null)").
  const handleRefresh = async () => {
    void refreshStoreOrder(true);
    setRefreshing(true);
    try {
      await handleCheckForUpdates();
    } finally {
      setRefreshing(false);
    }
  };

  // After a plugin package change (install / uninstall / update), uniformly wrap up: invalidate draft sessions and refresh skills,
  // to avoid dangling or old-version capabilities left in the session.
  const refreshAfterPluginChange = useCallback(async () => {
    await invalidateDeferredDraftSessionForSkillChange({
      workspacePath,
      workspaceIdentity: normalizedWorkspaceIdentity ?? undefined,
      reason: "settings-plugin-enabled",
    });
    await refreshSharedSkillStoreForWorkspace({
      workspacePath,
      workspaceIdentity: normalizedWorkspaceIdentity,
      skillsService,
    });
  }, [normalizedWorkspaceIdentity, skillsService, workspacePath]);

  const uninstall = usePluginUninstall({
    store: usePluginManagementStore,
    pluginService: operationService,
    installedPlugins,
    plugins,
    activeOperations,
    onAfterUninstall: async () => {
      await refreshAfterPluginChange();
    },
  });

  const handleInstall = useCallback(
    async (item: StorePluginItem) => {
      // Example prompts for uninstalled entries also go through here: an incompatible version cannot be installed (§4.3), and entries other than the button are blocked as well.
      if (isStoreItemInstallBlocked(item)) return;
      const succeeded = item.restorable
        ? await restoreBuiltin(item.id, operationService)
        : await installPlugin(item.name, item.marketplace, operationService, "user");
      // On failure or when the target has switched there is no new capability to deliver, so the draft runtime must not be invalidated.
      if (!succeeded) return;
      await refreshAfterPluginChange();
    },
    [installPlugin, operationService, refreshAfterPluginChange, restoreBuiltin],
  );

  const handleUpdatePlugin = useCallback(
    async (pluginId: string) => {
      await updatePlugin(pluginId, operationService);
      if (usePluginManagementStore.getState().error) {
        return;
      }
      // An upgrade replaces the Skill, Command and MCP definitions together; an old entry would only refresh the store list,
      // and the pre-warmed draft session would keep carrying the old version or even empty capabilities, so a new session was still unusable after "upgrade succeeded".
      await refreshAfterPluginChange();
    },
    [operationService, refreshAfterPluginChange, updatePlugin],
  );

  const handleCheckForUpdates = useCallback(async () => {
    const succeeded = await updateMarketplace(null, operationService);
    if (!succeeded) {
      const message = usePluginManagementStore.getState().error;
      if (message) {
        toast(message);
      }
      return;
    }
    const pendingCount = usePluginManagementStore
      .getState()
      .installedPlugins.filter(hasInstallableUpdate).length;
    if (pendingCount > 0) {
      toast(
        intl.formatMessage(
          { id: "settings.plugins.checkForUpdates.found" },
          { count: String(pendingCount) },
        ),
      );
      return;
    }
    toast(intl.formatMessage({ id: "settings.plugins.checkForUpdates.none" }));
  }, [intl, operationService, updateMarketplace]);

  const handleAddMarketplace = useCallback(
    async (source: string) => {
      const succeeded = await addMarketplace(source, operationService);
      // The error for adding a market source must be shown at the same level as the submit entry; otherwise the global error bar would be pressed underneath by the Dialog overlay.
      setAddMarketplaceError(
        succeeded ? null : (usePluginManagementStore.getState().error ?? null),
      );
      // A custom market does not belong to the public segment; after adding successfully, switch directly to "Personal", so the user immediately sees the source just added.
      if (succeeded) setSegment("personal");
      return succeeded;
    },
    [addMarketplace, operationService],
  );

  const handleUsePrompt = useCallback(
    (item: StorePluginItem, prompt: string) => {
      // When not installed, clicking a prompt first guides the install and does not create a new session.
      if (!item.installed) {
        void handleInstall(item);
        return;
      }
      if (!workspacePath || !onCreateTask) {
        return;
      }
      // The original entry bypassed Root's standard new-task orchestration and only wrote the session store,
      // the Settings overlay would not exit, and a composer remount could also overwrite the prefill. It now delegates uniformly to Root,
      // and reuses the canonical Plugin link of the @ Picker, adding no second set of reference semantics.
      onCreateTask({
        initialPrompt: buildPluginStoreTryPrompt({ item, locale, prompt }),
        initialPromptMention: buildPluginStoreTryMention({ item, locale }),
      });
    },
    [handleInstall, locale, onCreateTask, workspacePath],
  );

  const actions: PluginStoreActions = useMemo(
    () => ({
      onOpenDetail: openDetail,
      // The main navigation is handed to the root draft, and the sidebar keeps the binding of the pane it belongs to.
      onOpenUi:
        embedded || onOpenDraftUi
          ? (item) =>
              void pluginUi.open(
                item.id,
                item.info?.enabled
                  ? undefined
                  : () => setEnabled(item.id, true, operationService, "user"),
              )
          : undefined,
      onSetEnabled: (pluginId, enabled) => {
        void setEnabled(pluginId, enabled, operationService, "user");
      },
      onInstall: (item) => void handleInstall(item),
      onUninstall: uninstall.requestUninstall,
      onUpdate: (pluginId) => void handleUpdatePlugin(pluginId),
      activeOperations,
      togglingPluginId,
    }),
    [
      handleInstall,
      handleUpdatePlugin,
      openDetail,
      activeOperations,
      uninstall.requestUninstall,
      pluginUi,
      operationService,
      setEnabled,
      togglingPluginId,
      embedded,
      onOpenDraftUi,
    ],
  );

  if (!workspacePath) {
    return (
      <div className="rounded-lg border border-border bg-card px-3 py-2 text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "settings.plugins.noWorkspace" })}
      </div>
    );
  }

  const detailUpdatePending = canUpdatePluginItem(detailItem);

  return (
    <div
      ref={rootRef}
      className="@container/plugin-store space-y-5"
      data-testid="plugin-store-root"
      data-view={view}
    >
      {!embedded ? (
        <SettingsBreadcrumbReporter
          items={
            view === "detail" && detailItem
              ? [{ label: resolveItemDisplayName(detailItem, locale) }]
              : []
          }
          onSectionSelect={backToStore}
        />
      ) : null}
      {view === "detail" ? (
        <Button variant="ghost" data-testid="plugin-store-detail-back" onClick={backToStore}>
          <ArrowLeft className="size-4" aria-hidden="true" />
          {intl.formatMessage({ id: "settings.plugins.store.back" })}
        </Button>
      ) : null}
      {view === "store" ? (
        // Align with the prototype: title and actions on the same row, subtitle removed, compressing the header information density.
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {onBack ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={intl.formatMessage({ id: "project.back" })}
                onClick={onBack}
              >
                <ArrowLeft className="size-4" aria-hidden="true" />
              </Button>
            ) : null}
            <h1
              data-testid="plugin-store-title"
              className="text-ui-xl font-semibold tracking-tight text-foreground"
            >
              {intl.formatMessage({ id: "workspace.openPluginsSettings" })}
            </h1>
          </div>
          {/* Top bar actions: refresh / marketplace source management / add / plugin management. */}
          <div className="flex flex-wrap items-center gap-2">
            <ControlHintTooltip
              title={
                refreshing
                  ? intl.formatMessage({ id: "settings.plugins.refreshing" })
                  : intl.formatMessage({ id: "settings.plugins.refresh" })
              }
            >
              <Button
                type="button"
                data-testid="plugin-store-refresh"
                variant="secondary"
                size="icon-lg"
                aria-label={
                  refreshing
                    ? intl.formatMessage({ id: "settings.plugins.refreshing" })
                    : intl.formatMessage({ id: "settings.plugins.refresh" })
                }
                onClick={() => void handleRefresh()}
                disabled={refreshing}
              >
                <RefreshCw
                  className={refreshing ? "size-3.5 animate-spin" : "size-3.5"}
                  aria-hidden="true"
                />
              </Button>
            </ControlHintTooltip>
            <ControlHintTooltip
              title={intl.formatMessage({ id: "settings.plugins.store.sources.title" })}
            >
              <Button
                type="button"
                data-testid="plugin-store-sources-open"
                variant="secondary"
                size="icon-lg"
                aria-label={intl.formatMessage({ id: "settings.plugins.store.sources.title" })}
                onClick={() => setSourcesOpen(true)}
              >
                <Store className="size-3.5" aria-hidden="true" />
              </Button>
            </ControlHintTooltip>
            <PluginAddMenu
              testId="plugin-store-create"
              variant="secondary"
              size="lg"
              isWebRemoteControl={isWebRemoteControl}
              onCreateTask={onCreateTask}
              onAddMarketplace={() => {
                setAddMarketplaceError(null);
                setAddSourceOpen(true);
              }}
            />
            <Button
              type="button"
              variant="default"
              size="lg"
              className="font-normal"
              data-testid="plugin-store-manage-open"
              onClick={() => setView("manage")}
            >
              {intl.formatMessage({ id: "settings.plugins.store.manageInstalled" })}
            </Button>
          </div>
        </div>
      ) : null}

      {/* A source error may carry a long continuous path; line breaks are allowed, so the error text does not widen the content on narrow screens. */}
      {error && !addSourceOpen ? (
        <div
          className="break-words rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive"
          data-testid="plugin-store-error"
        >
          {error}
        </div>
      ) : null}

      {!error && isSparkCatalogOff(marketplaces) ? (
        <div
          className="break-words rounded-lg border border-border bg-muted/40 px-3 py-2 text-ui-base text-muted-foreground"
          data-testid="plugin-store-catalog-off"
        >
          {intl.formatMessage({ id: "pluginStore.catalogOff" })}
        </div>
      ) : null}

      {view === "manage" ? (
        <div data-testid="plugin-store-manage" className="space-y-4">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              data-testid="plugin-store-manage-back"
              aria-label={intl.formatMessage({ id: "project.back" })}
              onClick={backToStore}
            >
              <ArrowLeft className="size-4" aria-hidden="true" />
            </Button>
            <h1 className="text-ui-xl font-semibold">
              {intl.formatMessage({ id: "settings.plugins.store.manageInstalled" })}
            </h1>
          </div>
          <PluginsSection
            mode="market"
            isDesktop={isDesktop}
            isMacDesktop={isMacDesktop}
            isWindowsDesktop={isWindowsDesktop}
            workspacePath={workspacePath}
            workspaceIdentity={workspaceIdentity}
            isWebRemoteControl={isWebRemoteControl}
            initialScopeKey={managementScope}
            onScopeChange={setManagementScope}
            onCreateTask={onCreateTask}
            onOpenPluginStore={(_scope, intent) => {
              backToStore();
              if (intent === "add-marketplace") setAddSourceOpen(true);
            }}
            onOpenUi={
              embedded || onOpenDraftUi
                ? (item, target, enable) => {
                    if (
                      (target?.workspaceIdentity?.trim() || target?.workspacePath) !==
                      (workspaceIdentity?.trim() || workspacePath)
                    ) {
                      toast(intl.formatMessage({ id: "settings.plugins.store.ui.needsSession" }));
                      return;
                    }
                    void pluginUi.open(item.id, enable);
                  }
                : undefined
            }
          />
        </div>
      ) : view === "detail" && detailItem ? (
        <PluginStoreDetailView
          item={detailItem}
          actions={actions}
          describeEntry={describeCache[detailItem.id]}
          onRetryDescribe={() =>
            void describePlugin(
              detailItem.id,
              detailItem.name,
              detailItem.marketplace,
              operationService,
              true,
            )
          }
          onUsePrompt={handleUsePrompt}
          advanced={
            detailItem.info ? (
              <div className="space-y-4">
                {detailUpdatePending ? (
                  <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
                    <div className="min-w-0">
                      <p className="text-ui-base font-medium text-foreground">
                        {detailItem.installedMeta?.updateStatus === "update-available"
                          ? intl.formatMessage(
                              { id: "settings.plugins.detail.updateAvailable" },
                              { version: detailItem.installedMeta?.latestVersion ?? "" },
                            )
                          : intl.formatMessage({ id: "settings.plugins.detail.versionChanged" })}
                      </p>
                      <p className="text-ui-xs text-foreground-subtle">
                        {intl.formatMessage({
                          id: "settings.plugins.detail.updateNewSessionsNote",
                        })}
                      </p>
                    </div>
                    <Button
                      type="button"
                      data-testid="plugin-store-detail-update"
                      variant="outline"
                      size="sm"
                      disabled={activeOperations.some(
                        (operation) => operation.id === `plugin:update:${detailItem.id}`,
                      )}
                      onClick={() => void handleUpdatePlugin(detailItem.id)}
                    >
                      {intl.formatMessage({ id: "settings.plugins.detail.update" })}
                    </Button>
                  </div>
                ) : null}
                <PluginStoreAdvancedSection>
                  {detailPluginWarnings.length > 0 ? (
                    <div>
                      <div className="mb-2 text-ui-xs font-medium text-foreground">
                        {intl.formatMessage({ id: "settings.plugins.detail.warnings" })}
                      </div>
                      <PluginWarningList warnings={detailPluginWarnings} />
                    </div>
                  ) : null}
                  <PluginDetailRow
                    label={intl.formatMessage({ id: "settings.plugins.detail.rootPath" })}
                    value={detailItem.info.rootPath}
                  />
                  {(detailItem.info.hookDetails ?? []).length > 0 ? (
                    <PluginHookDetails hooks={detailItem.info.hookDetails ?? []} />
                  ) : null}
                </PluginStoreAdvancedSection>
              </div>
            ) : undefined
          }
        />
      ) : null}
      <div hidden={view !== "store"}>
        <PluginStoreListView
          order={storeOrder}
          items={items}
          marketplaces={marketplaces}
          actions={actions}
          loading={
            loading ||
            activeOperations.some((operation) => operation.id.startsWith("marketplace:update:"))
          }
          query={query}
          onQueryChange={setQuery}
          onSearchSubmit={() => {
            if (!query.trim()) return;
            void reportAppTelemetryEvent(
              platform,
              {
                elementName: "plugin_discovery",
                eventRegion: "app",
                eventType: "view",
                eventExtraDetail: {
                  schema_version: "1",
                  action: "search",
                  entry: embedded ? "side_pane_market" : "store_list",
                  client_kind: isWebRemoteControl ? "mobile" : "desktop",
                },
              },
              "plugin-discovery",
            );
          }}
          segment={segment}
          onSegmentChange={setSegment}
        />
      </div>

      <Dialog
        open={pluginUi.surfaces.length > 1}
        onOpenChange={(open) => {
          if (!open) pluginUi.closeSelection();
        }}
      >
        <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
          <DialogTitle>
            {intl.formatMessage({ id: "settings.plugins.store.ui.chooseSurface" })}
          </DialogTitle>
          {pluginUi.surfaces.map((surface) => (
            <Button
              key={surface.id}
              variant="outline"
              onClick={() => pluginUi.selectSurface(surface)}
            >
              {resolvePluginUiSurfaceTitle(surface.title, locale)}
            </Button>
          ))}
        </DialogContent>
      </Dialog>

      <PluginUninstallConfirmDialog
        open={uninstall.pendingPlugin !== null}
        pluginName={
          uninstall.pendingPlugin
            ? resolvePluginDisplayName(
                itemById.get(uninstall.pendingPlugin.id) ?? {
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
      <PluginStoreSourcesDialog
        open={sourcesOpen}
        onOpenChange={setSourcesOpen}
        marketplaces={marketplaces}
        onUpdateMarketplace={(marketplace) => void updateMarketplace(marketplace, operationService)}
        onRemoveMarketplace={(marketplace) => void removeMarketplace(marketplace, operationService)}
        activeOperations={activeOperations}
      />
      <AddMarketplaceSourceDialog
        open={addSourceOpen}
        onOpenChange={setAddSourceOpen}
        onAddMarketplace={handleAddMarketplace}
        activeOperations={activeOperations}
        error={addMarketplaceError}
      />
    </div>
  );
}

/**
 * Login region of the plugin store (docs/plugin-marketplace-ui-ux.md "Targeted display by login region").
 *
 * The region is derived only from the read state of useOAuth (activeProvider, loadingProviders, activeProviderReadFailed),
 * with no separate cache; reading or failed is unknown. useOAuth reads activeProvider only once at mount;
 * while the store page stays resident the user may log out, switch accounts or switch entries, so subscribe to the existing login signals in the store
 * (user identity and OAuth success sequence number) and re-read on change. No timeout or polling is used.
 */
function usePluginLoginRegion(): { region: PluginLoginRegion; pending: boolean } {
  const { activeProvider, activeProviderReadFailed, loadingProviders, refreshProviders } =
    useOAuth();
  const userId = useSparkStore((state) => state.user?.id ?? null);
  const oauthSuccessSeq = useSparkStore((state) => state.oauthSuccessSeq);
  // useOAuth has already read once at mount, so only respond here to later login state changes.
  const observedRef = useRef({ userId, oauthSuccessSeq });
  useEffect(() => {
    const observed = observedRef.current;
    if (observed.userId === userId && observed.oauthSuccessSeq === oauthSuccessSeq) return;
    observedRef.current = { userId, oauthSuccessSeq };
    void refreshProviders();
  }, [oauthSuccessSeq, refreshProviders, userId]);
  return {
    region: resolvePluginLoginRegion({
      activeProvider,
      loading: loadingProviders,
      readFailed: activeProviderReadFailed,
    }),
    // Only while reading does the marketing jump wait; a read failure is a definite result, and is not waited on.
    pending: loadingProviders,
  };
}
