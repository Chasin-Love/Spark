import { useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { useSparkStore } from "@/store/StoreProvider.js";
import {
  OpenExtensionLogsContext,
  OpenExtensionViewContext,
} from "@/extension-slots/adapters/extensionViewsContext.js";
import {
  useExtensionSlotsState,
  useExtensionViewsService,
  useExtensionsService,
} from "@/extension-slots/adapters/useExtensionSlots.js";
import { useExtensionGrantRequests } from "@/extension-slots/adapters/useExtensionGrants.js";
import { selectStaticViews } from "@/extension-slots/domain/slotSelectors.js";
import type { NotificationsShowResult } from "@spark/shared/extension-host";
import type {
  ExtensionViewSidePaneTab,
  OpenExtensionLogs,
  OpenExtensionView,
  StartExtensionDraft,
} from "@/extension-slots/contract.js";

/**
 * The entry for opening extension views (docs/plugins/extension-host.md §8). The owner of sidebar tabs is the App layer's panel state,
 * and here only "open some view" is translated into an extension-view tab handed to it:
 * - The view entries of the start page's "Extensions" section call it via useOpenExtensionView().
 * - Capability views.open: the Window Host asks the Renderer to open via an IExtensionViewsService event, with an acknowledgement after opening.
 * The product has only one sidebar, and tabs all open in the current workspace's sidebar; a view instance's scope follows the sidebar's current target.
 * View declarations come from the Window Host's static table (§16.1).
 * It also reports the App environment (UI language, §16.11): the language exists only in the Renderer, and extensions read it via the capability env.*.
 * It also provides the entry for opening the extension log tab (§16.8): the start page's "Extension logs" row calls it via useOpenExtensionLogs().
 * Capability workbench.startDraft (§18.1 H2) likewise arrives here via an IExtensionViewsService event, handed to the App layer's
 * onStartDraft (Root's new task), with an acknowledgement after takeover.
 * Capability grants.request (§18.1 H12) arrives here via an IExtensionGrantsService event, with an acknowledgement after the grant dialog is shown.
 * Capability notifications.show (§18.1 H8) arrives here via an IExtensionViewsService event: check the settings page's system notification switch,
 * prefix the title with the plugin name, and hand it to Main via preload; when the notification is clicked, open the view that plugin declared.
 */
export function ExtensionViewsProvider({
  onOpenTab,
  onOpenLogs,
  onStartDraft,
  children,
}: {
  onOpenTab: (tab: ExtensionViewSidePaneTab) => void;
  onOpenLogs: OpenExtensionLogs;
  onStartDraft: StartExtensionDraft;
  children: ReactNode;
}) {
  const service = useExtensionsService();
  const viewsService = useExtensionViewsService();
  const { intl, locale } = useSparkIntl();
  const platform = useOptionalPlatform();
  const notificationEnabled = useSparkStore((state) => state.notificationEnabled);
  const notificationEnabledRef = useRef(notificationEnabled);
  notificationEnabledRef.current = notificationEnabled;
  const intlRef = useRef(intl);
  intlRef.current = intl;
  const table = useExtensionSlotsState(service, (state) => state.table);
  const views = useMemo(() => selectStaticViews(table), [table]);
  const viewsRef = useRef(views);
  viewsRef.current = views;
  const onOpenTabRef = useRef(onOpenTab);
  onOpenTabRef.current = onOpenTab;
  // The subscription is rebuilt only with the service; callbacks read the latest copy (the App layer's callbacks change with read-only state, etc.).
  const onStartDraftRef = useRef(onStartDraft);
  onStartDraftRef.current = onStartDraft;
  useExtensionGrantRequests();

  // A stable entry: reads the latest snapshot and callbacks, without rebuilding the subscription when the snapshot changes.
  const openView = useCallback<OpenExtensionView>((viewId) => {
    const view = viewsRef.current.find((candidate) => candidate.id === viewId);
    if (!view) return false;
    onOpenTabRef.current({
      id: `extension-view:${view.id}`,
      type: "extension-view",
      viewId: view.id,
      title: view.title,
      ...(view.icon ? { icon: view.icon } : {}),
      ...(view.scope === "app" ? { appScoped: true as const } : {}),
    });
    return true;
  }, []);

  // Reported when the language changes; also reported once more when the service is replaced (Window Host reconnect).
  useEffect(() => {
    if (!service) return;
    logger.lifecycle.info("[extension-slots] env report", { locale });
    void service.reportEnv({ locale }).catch((error: unknown) => {
      logger.lifecycle.warn("[extension-slots] env report failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    });
  }, [locale, service]);

  useEffect(() => {
    if (!viewsService) return;
    const subscription = viewsService.onDynamicViewOpenRequests(undefined)((request) => {
      const ok = openView(request.viewId);
      logger.lifecycle.info("[extension-slots] views.open", {
        viewId: request.viewId,
        scope: request.scope.kind,
        ok,
      });
      void viewsService
        .ackViewOpen({
          requestId: request.requestId,
          ok,
          ...(ok ? {} : { error: `view is not available: ${request.viewId}` }),
        })
        .catch((error: unknown) => {
          logger.lifecycle.warn("[extension-slots] views.open ack failed", {
            message: error instanceof Error ? error.message : String(error),
          });
        });
    });
    return () => subscription.dispose();
  }, [openView, viewsService]);

  useEffect(() => {
    if (!viewsService) return;
    const subscription = viewsService.onDynamicDraftRequests(undefined)((request) => {
      let ok = false;
      try {
        ok = onStartDraftRef.current({
          text: request.text,
          ...(request.workspace ? { workspace: request.workspace } : {}),
        });
      } catch (error) {
        logger.lifecycle.warn("[extension-slots] workbench.startDraft failed", {
          pluginId: request.pluginId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
      // Do not record the text itself, only the length.
      logger.lifecycle.info("[extension-slots] workbench.startDraft", {
        pluginId: request.pluginId,
        chars: request.text.length,
        workspace: request.workspace ? "explicit" : "current",
        ok,
      });
      void viewsService
        .ackDraftRequest({
          requestId: request.requestId,
          ok,
          ...(ok ? {} : { error: "this window cannot start a draft now" }),
        })
        .catch((error: unknown) => {
          logger.lifecycle.warn("[extension-slots] workbench.startDraft ack failed", {
            message: error instanceof Error ? error.message : String(error),
          });
        });
    });
    return () => subscription.dispose();
  }, [viewsService]);

  // notifications.show (§18.1 H8): the Window Host has already checked tier, detail page switch, and quota; here the settings page switch is checked, then handed to Main.
  useEffect(() => {
    if (!viewsService) return;
    const subscription = viewsService.onDynamicNotificationRequests(undefined)((request) => {
      const ack = (result: NotificationsShowResult) => {
        // Do not record the title and body.
        logger.lifecycle.info("[extension-slots] notifications.show", {
          pluginId: request.pluginId,
          shown: result.shown,
          reason: result.reason ?? null,
        });
        void viewsService
          .ackNotificationRequest({ requestId: request.requestId, result })
          .catch((error: unknown) => {
            logger.lifecycle.warn("[extension-slots] notifications.show ack failed", {
              message: error instanceof Error ? error.message : String(error),
            });
          });
      };
      if (!notificationEnabledRef.current) {
        ack({ shown: false, reason: "disabled" });
        return;
      }
      const show = platform?.showExtensionNotification;
      if (!show) {
        ack({ shown: false, reason: "unsupported" });
        return;
      }
      const title = intlRef.current.formatMessage(
        { id: "extensions.notifications.title" },
        { plugin: request.pluginName, title: request.title },
      );
      void show({
        pluginId: request.pluginId,
        title,
        body: request.body,
        ...(request.viewId ? { viewId: request.viewId } : {}),
      }).then(ack, (error: unknown) => {
        logger.lifecycle.warn("[extension-slots] notifications.show failed", {
          pluginId: request.pluginId,
          name: error instanceof Error ? error.name : typeof error,
        });
        ack({ shown: false, reason: "unsupported" });
      });
    });
    return () => subscription.dispose();
  }, [platform, viewsService]);

  // When an extension notification is clicked: open only the view in the static table that belongs to this plugin (Main has already focused the window).
  useEffect(() => {
    if (!platform?.onExtensionNotificationClick) return;
    return platform.onExtensionNotificationClick((click) => {
      const view = click.viewId
        ? viewsRef.current.find((candidate) => candidate.id === click.viewId)
        : undefined;
      const opened = Boolean(view && view.pluginId === click.pluginId && openView(view.id));
      logger.lifecycle.info("[extension-slots] notification click", {
        pluginId: click.pluginId,
        view: Boolean(click.viewId),
        opened,
      });
    });
  }, [openView, platform]);

  return (
    <OpenExtensionViewContext.Provider value={service ? openView : null}>
      <OpenExtensionLogsContext.Provider value={service ? onOpenLogs : null}>
        {children}
      </OpenExtensionLogsContext.Provider>
    </OpenExtensionViewContext.Provider>
  );
}
