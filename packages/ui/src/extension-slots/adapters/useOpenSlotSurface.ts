import { useCallback, useRef } from "react";
import { isRemoteWorkspaceIdentity } from "@spark/shared";
import { toast } from "@/components/ui/toast.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useOptionalServices } from "@/hooks/useServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import {
  documentViewerInstance,
  resolvePluginUiSurfaceTitle,
  useOpenPluginUi,
  usePluginUiPaneTarget,
  type DraftPluginUiOpenRequest,
} from "@/plugin-ui/index.js";
import type { NavPrimarySlotProps, SlotSurfaceTarget } from "@/extension-slots/contract.js";

/**
 * Surface target for a slot: opens the plugin's MCP App page (docs/plugins/extension-host.md §16.3).
 * The page must be attached to a session. If the focused pane has a session (a draft uses its warm-up session), open it there; with no session, hand it to the Shell's
 * handleOpenDraftPluginUi: it enters the root draft first, and the draft's SessionPane opens it once the warm-up session is ready.
 * It uses the same primitives as the plugin marketplace's open UI (listSurfaces, documentViewerInstance, title resolution, hint text),
 * with only one extra branch here: "use the focused pane's session directly if it has one".
 */
export function useOpenSlotSurface(
  shell: NavPrimarySlotProps,
): (target: SlotSurfaceTarget) => void {
  const platform = useOptionalPlatform();
  const bridge = useOptionalServices()?.pluginUiBridgeService;
  const openPluginUi = useOpenPluginUi();
  const { intl, locale } = useSparkIntl();
  const paneTarget = usePluginUiPaneTarget({
    workspacePath: shell.workspacePath,
    workspaceIdentity: shell.workspaceIdentity,
    remoteSessionId: shell.workspaceRemoteSessionId,
    sessionId: shell.sessionId,
  });
  // Read the latest values at click time: the open entry stays stable and is not rebuilt as panes or sessions change.
  const latestRef = useRef({ shell, platform, bridge, openPluginUi, intl, locale, paneTarget });
  latestRef.current = { shell, platform, bridge, openPluginUi, intl, locale, paneTarget };

  return useCallback((target: SlotSurfaceTarget) => {
    const current = latestRef.current;
    // Decide the path at the moment of the click: the focused pane's session, or the root draft. The pane mounts only after going back to the main conversation view,
    // and the warm-up session registers with it; the decision cannot wait until listSurfaces returns, or the same click would switch paths.
    const sessionId = current.openPluginUi ? current.paneTarget.sessionId : null;
    const scope = sessionId
      ? current.paneTarget
      : {
          workspacePath: current.shell.workspacePath,
          workspaceIdentity: current.shell.workspaceIdentity,
          remoteSessionId: current.shell.workspaceRemoteSessionId,
        };
    const remote =
      Boolean(scope.remoteSessionId) || isRemoteWorkspaceIdentity(scope.workspaceIdentity ?? "");
    const message = (id: string) => current.intl.formatMessage({ id });
    if (!current.platform?.pluginSandbox || !current.bridge || remote) {
      logger.lifecycle.info("[extension-slots] open surface unsupported", {
        itemId: target.itemId,
        remote,
      });
      toast(message("settings.plugins.store.ui.unsupported"));
      return;
    }
    const onOpenDraftUi = current.shell.onOpenDraftUi;
    if (!sessionId && !onOpenDraftUi) {
      toast(message("settings.plugins.store.ui.needsSession"));
      return;
    }
    const bridge = current.bridge;
    const openPluginUi = current.openPluginUi;
    void (async () => {
      try {
        const surfaces = await bridge.listSurfaces({
          workspacePath: scope.workspacePath,
          ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
        });
        const surface = surfaces.find(
          (item) => item.pluginId === target.pluginId && item.id === target.surfaceId,
        );
        if (!surface) {
          logger.lifecycle.warn("[extension-slots] open surface unavailable", {
            itemId: target.itemId,
            surfaceId: target.surfaceId,
          });
          toast(message("settings.plugins.store.ui.unavailable"));
          return;
        }
        const request: DraftPluginUiOpenRequest = {
          workspacePath: scope.workspacePath,
          ...(scope.workspaceIdentity ? { workspaceIdentity: scope.workspaceIdentity } : {}),
          remoteSessionId: null,
          pluginId: surface.pluginId,
          surfaceId: surface.id,
          serverName: surface.server,
          resourceUri: surface.resourceUri,
          ...documentViewerInstance(surface.resourceUri),
          title: resolvePluginUiSurfaceTitle(surface.title, latestRef.current.locale),
        };
        logger.lifecycle.info("[extension-slots] open surface", {
          itemId: target.itemId,
          surfaceId: surface.id,
          path: sessionId ? "session" : "draft",
          sessionId,
        });
        if (sessionId && openPluginUi) openPluginUi({ ...request, parentSessionId: sessionId });
        else onOpenDraftUi?.(request);
      } catch (error) {
        logger.lifecycle.warn("[extension-slots] open surface failed", {
          itemId: target.itemId,
          message: error instanceof Error ? error.message : String(error),
        });
        toast(error instanceof Error ? error.message : String(error), { variant: "warning" });
      }
    })();
  }, []);
}
