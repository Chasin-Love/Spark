import { retainPluginUiSession } from "@/plugin-ui/adapters/pluginUiPaneSession.js";
import { clearPluginUiModelContexts } from "@/plugin-ui/adapters/pluginUiModelContextEvents.js";
import { pluginUiStateKey } from "@/plugin-ui/adapters/pluginUiStateKey.js";
import { reportAppTelemetryEvent } from "@/lib/appTelemetry.js";
import { getPluginUiSessionActions } from "./pluginUiSessionActions.js";
import { logger } from "@/logger.js";
import { createPluginUiMessagePortTransport } from "@/plugin-ui/adapters/messagePortTransport.js";
import { createPluginUiDownloadInteraction } from "@/plugin-ui/adapters/pluginUiDownloads.js";
import { readPluginUiStyleVariables } from "@/plugin-ui/adapters/readPluginUiStyleVariables.js";
import {
  createPluginUiHostController,
  type PluginUiHostController,
  type PluginUiHostPhase,
} from "@/plugin-ui/app/pluginUiHostController.js";
import { createPluginUiResourceNotificationRegistrar } from "@/plugin-ui/app/pluginUiResourceNotificationBus.js";
import {
  clearPluginUiWidgetState,
  getPluginUiWidgetState,
  setPluginUiWidgetState,
} from "@/plugin-ui/app/pluginUiWidgetStateStore.js";
import type {
  McpUiAppCapabilities,
  McpUiHostContext,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import type { PluginSandboxHandle } from "@spark/shared/mcp-apps";
import { buildPluginSandboxScopeId } from "@spark/shared/mcp-apps";
import { clearPluginUiSurfaceFeed } from "../app/pluginUiSurfaceFeedStore.js";
import {
  PLUGIN_UI_CARD_DEFAULT_HEIGHT_PX,
  PLUGIN_UI_CARD_MAX_HEIGHT_PX,
  PLUGIN_UI_CARD_MIN_HEIGHT_PX,
} from "../contract.js";
import { buildPluginUiHostCapabilities } from "../domain/buildPluginUiHostCapabilities.js";
import {
  appAllowsDisplayMode,
  buildPluginUiHostContext,
} from "@/plugin-ui/domain/buildPluginUiHostContext.js";

import { acquireWorkspaceConnection } from "@/v4/workspaceConnectionRegistry.js";
import type { IServiceAccessor } from "@spark/services";
import type { IPlatformService } from "@spark/shared";
import { buildPluginUiSessionKey } from "../contract.js";
import type { Page, UsePluginUiHostInput, UsePluginUiHostResult } from "./pluginUiHostTypes.js";
import { createPluginUiPagePlane } from "./pluginUiPagePlane.js";
import { pluginUiPages } from "./pluginUiPageRegistry.js";
import { attachPluginUiResourceDeltaFeed } from "./pluginUiResourceDeltaFeed.js";
type Platform = IPlatformService;
type Services = IServiceAccessor;
export function createPage(
  key: string,
  input: UsePluginUiHostInput,
  platform: Platform,
  services: Services,
): Page {
  const reportUsage = (action: string, failed = false) => {
    void reportAppTelemetryEvent(
      platform,
      {
        elementName: failed ? "plugin_runtime_error" : "plugin_usage",
        eventRegion: "app",
        eventType: "result",
        eventExtraDetail: {
          schema_version: "1",
          action,
          plugin_id: input.presentation.pluginId,
          plugin_component: "ui",
          client_kind: "desktop",
          ...(failed ? { error_category: "unknown", result: "failure" } : {}),
        },
      },
      "plugin-ui",
    );
  };
  const bridge = services.pluginUiBridgeService!;
  const sandboxPlatform = platform.pluginSandbox!;
  const surfaceKey = key;
  const latest = { current: input };
  const listeners = new Set<() => void>();
  let surfaceStateKey: string | undefined;
  let controller: PluginUiHostController | null = null;
  let releaseFeed: (() => void) | undefined;
  let releaseLease: (() => void) | undefined;
  let releaseDraft: (() => void) | undefined;
  let executionKey = "";
  let disposed = false;
  let starting = false;
  let incarnation = 0;
  let releasing: Promise<unknown> = Promise.resolve();
  let recycling: Promise<boolean> | undefined;
  let activityFeed = "";
  let contextInputs = "";
  let lastFeed = "";
  let lastContext = "";
  let appIdentity: string | undefined;
  const notify = () => {
    for (const listener of listeners) listener();
  };
  let snapshot: UsePluginUiHostResult = {
    pageKey: key,
    supported: true,
    phase: "idle",
    handle: null,
    height: PLUGIN_UI_CARD_DEFAULT_HEIGHT_PX,
    error: null,
    appCapabilities: undefined,
    reload: () => {
      clearPluginUiWidgetState(key);
      void page.suspend(true).then(ensure);
    },
  };
  const patch = (value: Partial<UsePluginUiHostResult>) => {
    snapshot = { ...snapshot, ...value };
    notify();
  };
  const setPhase = (phase: PluginUiHostPhase) => patch({ phase });
  const setHandle = (handle: PluginSandboxHandle) => {
    if (appIdentity && appIdentity !== handle.instance.appIdentity) clearPluginUiWidgetState(key);
    appIdentity = handle.instance.appIdentity;
    const fresh =
      snapshot.handle?.sandboxId !== handle.sandboxId || snapshot.handle?.initId !== handle.initId;
    patch({ handle });
    if (fresh) pluginUiPages.prepared(page, handle.resourceMeta?.backgroundRetention === true);
    plane.mount(handle);
    syncExecution();
  };
  const setHeight = (height: number) => patch({ height });
  const setError = (error: string) => patch({ error });
  const syncDisplayModes = (appCapabilities: McpUiAppCapabilities | undefined) => {
    // Capabilities are known only after the handshake; it used to load in the background, so a fullscreen-only page does not flash as inline first.
    plane.setAllowedDisplayModes(
      appCapabilities === undefined
        ? []
        : (["inline", "fullscreen"] as const).filter((mode) =>
            appAllowsDisplayMode(
              appCapabilities,
              mode,
              latest.current.presentation.preferredDisplayMode,
            ),
          ),
    );
  };
  const setAppCapabilities = (appCapabilities: McpUiAppCapabilities | undefined) => {
    syncDisplayModes(appCapabilities);
    patch({ appCapabilities });
    if (appCapabilities)
      logger.lifecycle.info("[plugin-ui] display modes registered", {
        pluginId: latest.current.presentation.pluginId,
        scopeId: buildPluginSandboxScopeId(latest.current.scope.scope),
        availableDisplayModes: appCapabilities.availableDisplayModes ?? ["inline", "fullscreen"],
        preferredDisplayMode: latest.current.presentation.preferredDisplayMode,
      });
  };
  const plane = createPluginUiPagePlane({
    onVisibility(visible) {
      if (page.visible !== visible) pluginUiPages.visibility(page, visible);
      if (visible) ensure();
      syncExecution();
    },
    onCrash() {
      void page.suspend(true);
      patch({ phase: "error", error: "MCP App page stopped" });
    },
  });
  function syncExecution() {
    // Background frames used to be forcibly kept for all pages, and hidden pages kept consuming CPU; this is enabled only when the resource explicitly requests it.
    const active =
      controller !== null && snapshot.handle?.resourceMeta?.backgroundRetention === true;
    // A cold start with no anchor must also complete the handshake; display:none would keep the Electron guest from mounting the first time.
    // A non-interactive hosting surface is provided only during startup, and after the handshake a page that has not declared it immediately returns to the ordinary hiding policy.
    plane.setExecutionActive(active || (controller !== null && snapshot.phase !== "running"));
    const handle = snapshot.handle;
    if (!handle || !sandboxPlatform.setExecutionActive) return;
    const background = active && (!page.visible || document.hidden);
    const nextKey = `${handle.sandboxId}:${handle.initId}:${background}`;
    if (nextKey === executionKey) return;
    executionKey = nextKey;
    logger.lifecycle.info("[plugin-ui] background execution", {
      sessionId: input.scope.sessionId,
      sandboxId: handle.sandboxId,
      active: background,
    });
    void sandboxPlatform
      .setExecutionActive(handle.sandboxId, handle.initId, background)
      .catch((error: unknown) => {
        if (snapshot.handle !== handle || disposed) return;
        logger.warn("[plugin-ui] background execution failed", { error: String(error) });
      });
  }
  function onWindowVisibility() {
    if (!document.hidden && plane.hasVisibleAnchor()) void ensure();
    syncExecution();
  }
  async function ensure() {
    if (disposed || controller || starting || snapshot.phase === "error") return;
    starting = true;
    const epoch = ++incarnation;
    try {
      await releasing;
      surfaceStateKey = await pluginUiStateKey(surfaceKey);
      if (disposed || epoch !== incarnation) return;
      await pluginUiPages.reserve(page);
    } catch (error) {
      starting = false;
      patch({ phase: "error", error: String(error) });
      return;
    }
    if (disposed || epoch !== incarnation) {
      pluginUiPages.released(page);
      return;
    }
    starting = false;
    try {
      retainDraft();
      // The page independently holds an existing workspace connection lease; a card or pane exiting does not disconnect the background page.
      const connection = acquireWorkspaceConnection(
        latest.current.scope,
        services.sparkAgentService,
        platform.createLocalMediaPreviewUrl,
      );
      releaseLease = () => connection.release();
      const lease = connection.layer.acquire(latest.current.scope.sessionId);
      const runtimeStopped = () => {
        releaseDraft?.();
        releaseDraft = undefined;
        // A page becoming invalid does not mean the session is invalid; the plugin contexts already attached still belong to input waiting to be sent.
        void page.suspend(true);
        patch({ phase: "error", error: "MCP App runtime is no longer available" });
      };
      const offRestart = connection.transport.onRuntimeRestart(runtimeStopped);
      const offLifecycle = connection.transport.onRuntimeLifecycle?.((state) => {
        if (state === "unavailable") runtimeStopped();
      });
      releaseLease = () => {
        offRestart();
        offLifecycle?.();
        lease.release();
        connection.release();
      };
      releaseFeed = attachPluginUiResourceDeltaFeed(lease.store, latest.current.scope);
      patch({ phase: "preparing", error: null, handle: null });
      createController();
    } catch (error) {
      void page.suspend(true);
      patch({ phase: "error", error: String(error) });
    }
  }
  function createController() {
    const initialHostContext: McpUiHostContext = buildPluginUiHostContext({
      theme: latest.current.theme,
      locale: latest.current.locale,
      displayMode: latest.current.displayMode,
      width: latest.current.width,
      ...(latest.current.titleBar ? { titleBar: latest.current.titleBar } : {}),
      ...(latest.current.availableDisplayModes
        ? { availableDisplayModes: latest.current.availableDisplayModes }
        : {}),
      // Theme tokens are delivered with the initial hostContext, and updated via updateHostContext when the theme switches.
      styleVariables: readPluginUiStyleVariables(),
    });
    const scope = latest.current.scope;
    const presentation = latest.current.presentation;
    // Platform interactions (downloadFile) and the session interactions injected by the caller are merged into one; the capability declaration depends on whether the merged callback exists.
    const platformInteractions = createPluginUiDownloadInteraction({
      platform,
      bridge,
      scope,
      presentation,
      getInstance: () => {
        if (!snapshot.handle) throw new Error("MCP App is not prepared");
        return snapshot.handle.instance;
      },
    });
    const nextController = createPluginUiHostController({
      bridge,
      sampling: services?.pluginUiSamplingService,
      ...(services?.pluginUiAppToolsService ? { appTools: services.pluginUiAppToolsService } : {}),
      createTransport: createPluginUiMessagePortTransport,
      platform: sandboxPlatform,
      scope,
      presentation,
      // Registered in the routing table by generation; after that session's projection store receives a pluginUi.* delta, it delivers by (scopeId, generation).
      resourceNotifications: createPluginUiResourceNotificationRegistrar(
        scope,
        presentation.serverName,
      ),
      initialHostContext,
      getPreferredDisplayMode: () => latest.current.presentation.preferredDisplayMode,
      hostVersion: latest.current.hostVersion,
      getToolFeed: () => ({
        ...(latest.current.toolInput ? { toolInput: { arguments: latest.current.toolInput } } : {}),
        ...(latest.current.toolResult ? { toolResult: latest.current.toolResult } : {}),
        ...(latest.current.toolCancelled ? { toolCancelled: true } : {}),
      }),
      // The initial widgetState value is read directly from the host in-memory store (the sole owner), without caching another copy through props;
      // it is read only at port delivery; switching the display position still uses the same guest and in-memory state.
      getWidgetState: () => getPluginUiWidgetState(surfaceKey),
      getHostCapabilities: () =>
        buildPluginUiHostCapabilities({
          canSendFollowUpMessage: Boolean(latest.current.interactions?.onSendFollowUpMessage),
          canUpdateModelContext: Boolean(latest.current.interactions?.onUpdateModelContext),
          canSetWidgetState: true,
          canSample: Boolean(services?.pluginUiSamplingService && getPluginUiSessionActions(scope)),
          canSubscribeResources: true,
          canDownloadFile: Boolean(platformInteractions?.onDownloadFile),
          ...(scope.scope.kind === "surface"
            ? { surfaceId: scope.scope.surfaceId, surfaceStateKey }
            : {}),
        }),
      ...platformInteractions,
      // Forwarded through the latest ref, so a change of callback identity does not trigger a controller rebuild; absent replies -32601 (the port layer translates it into a ProtocolError).
      onSendFollowUpMessage: (payload, context) =>
        latest.current.interactions?.onSendFollowUpMessage
          ? latest.current.interactions.onSendFollowUpMessage(payload, context)
          : Promise.reject(Object.assign(new Error("Not supported"), { code: -32601 })),
      onUpdateModelContext: (payload) =>
        latest.current.interactions?.onUpdateModelContext
          ? latest.current.interactions.onUpdateModelContext(payload)
          : Promise.reject(Object.assign(new Error("Not supported"), { code: -32601 })),
      onUpdateWidgetState: async (widgetState) => {
        setPluginUiWidgetState(surfaceKey, widgetState);
      },
      onPhase: (next, detail) => {
        if (controller !== nextController) return;
        if (next === "running" && snapshot.phase !== "running") reportUsage("ui_ready");
        if (next === "error" && snapshot.phase !== "error") reportUsage("ui_open_request", true);
        // Each sandbox has only a few lifecycle events, and going through lifecycle is what gets them into the main log (for troubleshooting on the user's site).
        logger.lifecycle.info("[plugin-ui] lifecycle", {
          phase: next,
          sessionId: latest.current.scope.sessionId,
          pluginId: latest.current.presentation.pluginId,
          scopeId: buildPluginSandboxScopeId(latest.current.scope.scope),
          ...(detail?.error ? { error: detail.error } : {}),
        });
        if (next === "error") {
          void page.suspend(true);
          patch({ phase: "error", error: detail?.error ?? "MCP App failed" });
          return;
        }
        setPhase(next);
        if (detail?.handle) {
          setHandle(detail.handle);
          // The initial height declared by the resource replaces the fixed 240; still subject to the min / max clamp.
          const hint = detail.handle.resourceMeta?.heightHint;
          if (hint !== undefined) setHeight(clampCardHeight(hint, detail.handle));
          // The browser permissions declared by the resource arrive with the handle (earlier than the port) and go into hostContext for the page to feature-detect (spec draft `permissions`).
          const permissions = detail.handle.resourceMeta?.permissions;
          if (permissions?.length) {
            nextController.updateHostContext({
              permissions: Object.fromEntries(permissions.map((item) => [item, {}])),
            });
          }
        }
        if (detail?.error) setError(detail.error);
      },
      onInstanceClosed: () => {
        releaseDraft?.();
        releaseDraft = undefined;
        // A page becoming invalid does not mean the session is invalid; the plugin contexts already attached still belong to input waiting to be sent.
        void page.suspend(true);
        clearPluginUiWidgetState(key);
        patch({ phase: "error", error: "MCP App connection is no longer available" });
      },
      onActivity: () => {
        if (controller === nextController) pluginUiPages.activity(page);
      },
      onBusyChange: () => {
        if (controller === nextController) pluginUiPages.settled(page);
      },
      onAppCapabilities: setAppCapabilities,
      onHeight: (next) => setHeight(clampCardHeight(next, snapshot.handle)),
      onDisplayModeRequest: (mode) => latest.current.onDisplayModeRequest?.(mode) ?? mode,
      onOpenExternal: (url) => latest.current.onOpenExternal?.(url),
      log: (message, detail) => logger.warn(message, detail),
    });

    controller = nextController;
    reportUsage("ui_open_request");
    controller.start();
  }
  const task = buildPluginUiSessionKey(input.scope);
  const workspaceEvents = services.sparkTaskService.onDynamicWorkspaceEvent({
    workspacePath: input.scope.workspacePath,
    workspaceIdentity: input.scope.workspaceIdentity,
  })((event) => {
    if (
      event.type === "workspace_task_list_changed" &&
      event.reason === "task_deleted" &&
      event.taskId === input.scope.sessionId
    ) {
      clearPluginUiModelContexts(input.scope);
      pluginUiPages.removeTask(task);
    }
  });
  const page: Page = {
    kind: "mcp",
    key,
    task,
    visible: false,
    snapshot: () => snapshot,
    start: () => void ensure(),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    busy: () => controller?.isBusy() ?? false,
    running: () => controller !== null || starting,
    callPanelTool(toolName: string, args?: Record<string, unknown>) {
      if (!controller) return Promise.reject(new Error("MCP App page is not running"));
      return controller.callPanelTool(toolName, args);
    },
    notifyPanelToolResult(result: import("@spark/shared/mcp-apps").McpAppsToolResultPayload) {
      controller?.notifyToolResult(result);
    },
    bind(node, sidebar) {
      const off = plane.bind({
        node,
        kind: sidebar ? "sidebar" : "inline",
        container: node.closest<HTMLElement>("[data-sandbox-page-container]") ?? undefined,
      });
      ensure();
      return off;
    },
    update(next) {
      // A background inline anchor must not override the sidebar's current interaction context.
      if (next.enabled === false) return;
      latest.current = next;
      // Only the display anchor is re-selected, and the WebView is never destroyed or reloaded; the plugin's unsaved state stays in the same guest.
      syncDisplayModes(snapshot.appCapabilities);
      const nextContextInputs = JSON.stringify([
        next.theme,
        next.locale,
        next.displayMode,
        next.width,
        next.titleBar,
        next.availableDisplayModes,
        next.presentation.preferredDisplayMode,
      ]);
      if (nextContextInputs !== contextInputs) {
        contextInputs = nextContextInputs;
        const context = buildPluginUiHostContext({
          theme: next.theme,
          locale: next.locale,
          displayMode: next.displayMode,
          width: next.width,
          titleBar: next.titleBar,
          availableDisplayModes: next.availableDisplayModes,
          styleVariables: readPluginUiStyleVariables(),
        });
        const contextKey = JSON.stringify(context);
        if (contextKey !== lastContext) {
          lastContext = contextKey;
          controller?.updateHostContext(context);
        }
      }
      page.updateToolFeed(next);
    },
    updateToolFeed(next) {
      if (disposed) return;
      const activityKey = JSON.stringify([
        next.toolCallId,
        Boolean(next.toolResult),
        next.toolCancelled,
      ]);
      if (next.toolCallId && activityKey !== activityFeed) {
        activityFeed = activityKey;
        pluginUiPages.activity(page);
        void ensure();
      }
      latest.current = {
        ...latest.current,
        toolCallId: next.toolCallId,
        toolInput: next.toolInput,
        toolResult: next.toolResult,
        toolCancelled: next.toolCancelled,
      };
      const feed = JSON.stringify([
        next.toolCallId,
        next.toolInput,
        next.toolResult,
        next.toolCancelled,
      ]);
      if (feed !== lastFeed) {
        lastFeed = feed;
        if (next.toolInput) controller?.notifyToolInput({ arguments: next.toolInput });
        if (next.toolResult) controller?.notifyToolResult(next.toolResult);
        if (next.toolCancelled) controller?.notifyToolCancelled();
      }
    },
    async suspend(force = false) {
      if (!force) {
        if (recycling) return recycling;
        if (starting || !pluginUiPages.claimRecycle(page)) return false;
        const candidate = controller;
        const attempt = (async () => {
          if (candidate && !(await candidate.tryRecycle().catch(() => false))) return false;
          // The Agent atomically arbitrates busy/approval; an old controller that was reloaded or deleted while waiting must not release the new instance.
          if (candidate !== controller || disposed) return false;
          await page.suspend(true);
          // The user may reopen during arbitration; the old credential has been revoked and must be rebuilt from the same owner.
          if (!document.hidden && !disposed && plane.hasVisibleAnchor()) void ensure();
          return true;
        })();
        recycling = attempt;
        try {
          return await attempt;
        } finally {
          if (recycling === attempt) recycling = undefined;
          pluginUiPages.finishRecycle(page);
        }
      }
      incarnation++;
      starting = false;
      const previous = controller;
      controller = null;
      plane.setExecutionActive(false);
      executionKey = "";
      const previousHandle = snapshot.handle;
      const offFeed = releaseFeed,
        offLease = releaseLease;
      releaseFeed = undefined;
      releaseLease = undefined;
      patch({ phase: "idle", handle: null, appCapabilities: undefined });
      plane.setAllowedDisplayModes([]);
      // When an earlier release is not finished it must not prepare again; repeated retries also wait only on the same release chain.
      // Main actively navigating to about:blank triggers a navigation; the old generation observation is lifted first, so reclamation is not misreported as a crash.
      if (previousHandle) plane.prepareUnmount(previousHandle.sandboxId);
      if (previous) reportUsage("ui_close");
      const closing = previous?.dispose();
      releasing = Promise.all([releasing, closing]).then(() => {
        if (previousHandle) plane.unmount(previousHandle.sandboxId);
        offFeed?.();
        offLease?.();
        pluginUiPages.released(page);
      });
      await releasing;
      return true;
    },
    destroy() {
      if (disposed) return;
      document.removeEventListener("visibilitychange", onWindowVisibility);
      workspaceEvents.dispose();
      clearPluginUiSurfaceFeed(key);
      disposed = true;
      void page.suspend(true).finally(() => {
        plane.dispose();
        releaseDraft?.();
        releaseDraft = undefined;
      });
      clearPluginUiWidgetState(key);
      listeners.clear();
    },
  };
  function retainDraft() {
    releaseDraft ??= retainPluginUiSession(input.scope, () => {
      clearPluginUiModelContexts(input.scope);
      pluginUiPages.removeTask(task);
    });
  }
  retainDraft();
  plane.setAllowedDisplayModes([]);
  document.addEventListener("visibilitychange", onWindowVisibility);
  return page;
}

/** Card height clamp: the lower bound is the larger of the resource's `minFrameHeight` and the host minimum, and the upper bound is fixed. */
function clampCardHeight(next: number, handle: PluginSandboxHandle | null): number {
  const min = Math.max(PLUGIN_UI_CARD_MIN_HEIGHT_PX, handle?.resourceMeta?.minFrameHeight ?? 0);
  return Math.min(PLUGIN_UI_CARD_MAX_HEIGHT_PX, Math.max(min, next));
}
