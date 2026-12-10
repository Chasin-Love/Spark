import { AppBridge, type McpUiHostContext } from "@modelcontextprotocol/ext-apps/app-bridge";
import type {
  CallToolResult,
  ListResourceTemplatesResult,
  ListResourcesResult,
  ReadResourceResult,
} from "@modelcontextprotocol/client";
import { INVALID_PARAMS, ProtocolError } from "@modelcontextprotocol/client";
import type { IExtensionViewsService } from "@spark/services";
import type {
  ExtensionViewInput,
  ExtensionViewRequestMethod,
  ResolvedScope,
} from "@spark/shared/extension-host";
import {
  MCP_APPS_HANDSHAKE_TIMEOUT_MS,
  MCP_APPS_HOST_NAME,
  MCP_APPS_HOST_VERSION,
  type PluginSandboxHandle,
  type PluginSandboxPlatformPort,
} from "@spark/shared/mcp-apps";
import {
  buildPluginUiHostCapabilities,
  buildPluginUiHostContext,
  createPluginUiMessagePortTransport,
  createPluginUiPagePlane,
  readPluginUiStyleVariables,
  runPluginUiHostTeardown,
} from "@/plugin-ui/hostPrimitives.js";
import { PLUGIN_UI_SIDE_PANE_TITLE_BAR } from "@/plugin-ui/contract.js";
import { logger } from "@/logger.js";

// The extension view page (docs/plugins/extension-host.md §8): reuses the MCP App page layer (sandbox webview, port transport,
// official AppBridge, hostContext, and unmount order), with the backend swapped for the view channel of IExtensionViewsService.
// The tools/* and resources/* the page issues via window.forge (the compatibility layer injected by the sandbox) are all forwarded to the view MCP server in the extension process.
// An instance is created when the tab mounts and closed when it unmounts; after the owning extension process changes generation, the component rebuilds it under the new generation.

export type ExtensionViewPhase = "preparing" | "mounted" | "running" | "error";

export interface ExtensionViewPageSnapshot {
  phase: ExtensionViewPhase;
  error: string | null;
  instanceId: string | null;
  gen: number | null;
  /** Sandbox id: used by diagnostics and E2E to locate the page. */
  sandboxId: string | null;
}

export interface ExtensionViewPage {
  subscribe(listener: () => void): () => void;
  getSnapshot(): ExtensionViewPageSnapshot;
  /** The sidebar tab's anchor: the page fills this node. */
  bind(node: HTMLElement): () => void;
  /** UI language change: push host-context-changed. The theme is observed by the page itself on the root element. */
  setLocale(locale: string): void;
  dispose(): Promise<void>;
}

const OPEN_LINK_PROTOCOLS = new Set(["http:", "https:"]);

function currentTheme(): "light" | "dark" {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createExtensionViewPage(input: {
  service: IExtensionViewsService;
  platform: PluginSandboxPlatformPort;
  viewId: string;
  scope: ResolvedScope;
  /** The object to open when file.viewer opens a file (§16.5). */
  input?: ExtensionViewInput;
  locale: string;
  openExternal(url: string): void;
}): ExtensionViewPage {
  const { service, platform } = input;
  const listeners = new Set<() => void>();
  let snapshot: ExtensionViewPageSnapshot = {
    phase: "preparing",
    error: null,
    instanceId: null,
    gen: null,
    sandboxId: null,
  };
  let disposed = false;
  let handle: PluginSandboxHandle | null = null;
  let instanceId: string | null = null;
  let bridge: AppBridge | null = null;
  let attached = false;
  let handshake: ReturnType<typeof setTimeout> | undefined;
  let stopNotifications: { dispose(): void } | null = null;
  /** The uris the page subscribed to via resources/subscribe: resources/updated is delivered only to these. */
  const subscribed = new Set<string>();
  let locale = input.locale;

  const update = (next: Partial<ExtensionViewPageSnapshot>) => {
    if (disposed) return;
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };
  const fail = (error: unknown) => {
    logger.lifecycle.warn("[extension-view] page failed", {
      viewId: input.viewId,
      instanceId,
      message: describe(error),
    });
    update({ phase: "error", error: describe(error) });
  };
  const plane = createPluginUiPagePlane({
    onVisibility: () => undefined,
    onCrash: () => fail(new Error("Extension view page stopped")),
  });
  const buildContext = (): McpUiHostContext =>
    buildPluginUiHostContext({
      theme: currentTheme(),
      locale,
      displayMode: "fullscreen",
      availableDisplayModes: ["fullscreen"],
      width: 0,
      titleBar: PLUGIN_UI_SIDE_PANE_TITLE_BAR,
      styleVariables: readPluginUiStyleVariables(),
    });
  const pushContext = () => {
    if (attached) bridge?.setHostContext(buildContext());
  };
  // A theme switch changes the root element's classes and style variables: observe the DOM rather than React state, so the tokens read are the post-switch values.
  const themes = new MutationObserver(pushContext);
  themes.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme"],
  });

  const request = async (method: ExtensionViewRequestMethod, params?: object) => {
    if (disposed || !instanceId) throw new Error("Extension view was closed");
    return service.viewRequest({
      instanceId,
      method,
      ...(params ? { params: params as Record<string, unknown> } : {}),
    });
  };

  const attach = (active: AppBridge) => {
    active.onerror = fail;
    active.oninitialized = () => {
      clearTimeout(handshake);
      attached = true;
      logger.lifecycle.info("[extension-view] page initialized", {
        viewId: input.viewId,
        instanceId,
      });
      update({ phase: "running" });
      pushContext();
    };
    active.oncalltool = async (params) => (await request("tools/call", params)) as CallToolResult;
    active.onreadresource = async (params) =>
      (await request("resources/read", params)) as ReadResourceResult;
    active.onlistresources = async (params) =>
      (await request("resources/list", params ?? {})) as ListResourcesResult;
    active.onlistresourcetemplates = async (params) =>
      (await request("resources/templates/list", params ?? {})) as ListResourceTemplatesResult;
    active.setRequestHandler("resources/subscribe", async (message) => {
      await request("resources/subscribe", { uri: message.params.uri });
      subscribed.add(message.params.uri);
      return {};
    });
    active.setRequestHandler("resources/unsubscribe", async (message) => {
      subscribed.delete(message.params.uri);
      await request("resources/unsubscribe", { uri: message.params.uri });
      return {};
    });
    // A tab has only one presentation: a request for another mode is honestly answered with fullscreen.
    active.onrequestdisplaymode = async () => ({ mode: "fullscreen" });
    active.onopenlink = async (params) => {
      let url: URL;
      try {
        url = new URL(params.url);
      } catch {
        throw new ProtocolError(INVALID_PARAMS, `invalid link ${params.url}`);
      }
      // Allow only http(s): handing file: / custom schemes to the system would open local programs.
      if (!OPEN_LINK_PROTOCOLS.has(url.protocol)) {
        throw new ProtocolError(
          INVALID_PARAMS,
          `only http(s) links can be opened (${url.protocol})`,
        );
      }
      input.openExternal(url.toString());
      return {};
    };
    active.onloggingmessage = (params) => {
      logger.lifecycle.info("[extension-view] page log", {
        viewId: input.viewId,
        level: params.level,
        data: params.data,
      });
    };
  };

  const offPorts = platform.onPorts((event) => {
    if (disposed || event.sandboxId !== handle?.sandboxId || event.initId !== handle.initId) return;
    void bridge?.close();
    attached = false;
    logger.lifecycle.info("[extension-view] port attached", {
      viewId: input.viewId,
      instanceId,
      sandboxId: event.sandboxId,
    });
    // The SDK holds the previous context for diffing, so the same object cannot be shared.
    const active = new AppBridge(
      null,
      { name: MCP_APPS_HOST_NAME, version: MCP_APPS_HOST_VERSION },
      buildPluginUiHostCapabilities({
        canSendFollowUpMessage: false,
        canUpdateModelContext: false,
        canSetWidgetState: false,
        canSubscribeResources: true,
        canDownloadFile: false,
      }),
      { hostContext: buildContext() },
    );
    bridge = active;
    attach(active);
    clearTimeout(handshake);
    // A timeout reports only handshake failure and takes no part in state sync.
    handshake = setTimeout(
      () => fail(new Error("Extension view handshake timed out")),
      MCP_APPS_HANDSHAKE_TIMEOUT_MS,
    );
    void active.connect(createPluginUiMessagePortTransport(event.port)).catch(fail);
  });

  const preparation = (async () => {
    const prepared = await service.prepareView({
      viewId: input.viewId,
      scope: input.scope,
      ownerWebContentsId: await platform.getOwnerWebContentsId(),
      ...(input.input ? { input: input.input } : {}),
    });
    instanceId = prepared.instanceId;
    // Record the handle first: when the tab has already unmounted during preparation, dispose still has to release this sandbox registration.
    handle = prepared.sandbox;
    if (disposed) return;
    stopNotifications = service.onDynamicViewNotifications({ instanceId: prepared.instanceId })(
      (notification) => {
        if (!attached || !bridge) return;
        const uri = notification.params?.uri;
        // A resource change is delivered only to pages that subscribed to that uri.
        if (
          notification.method === "notifications/resources/updated" &&
          (typeof uri !== "string" || !subscribed.has(uri))
        )
          return;
        void bridge.notification(notification).catch(() => undefined);
      },
    );
    logger.lifecycle.info("[extension-view] prepared", {
      viewId: input.viewId,
      instanceId: prepared.instanceId,
      gen: prepared.gen,
      scope: input.scope.kind,
      input: input.input?.kind ?? null,
    });
    update({
      phase: "mounted",
      instanceId: prepared.instanceId,
      gen: prepared.gen,
      sandboxId: prepared.sandbox.sandboxId,
    });
    plane.mount(prepared.sandbox);
  })().catch(fail);

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    bind: (node) => plane.bind({ node, kind: "sidebar" }),
    setLocale(next) {
      if (next === locale) return;
      locale = next;
      pushContext();
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(handshake);
      offPorts();
      themes.disconnect();
      stopNotifications?.dispose();
      plane.prepareUnmount();
      await preparation;
      // The page first gets the cleanup window of ui/resource-teardown, then the bridge is closed and the sandbox registration released; the instance is then closed in the extension process.
      await runPluginUiHostTeardown({
        bridge: bridge as unknown as Parameters<typeof runPluginUiHostTeardown>[0]["bridge"],
        transport: null,
        wasAttached: attached,
        handle,
        platform,
        setTimer: (callback, ms) => {
          const timer = setTimeout(callback, ms);
          return () => clearTimeout(timer);
        },
      });
      plane.dispose();
      listeners.clear();
      if (instanceId) {
        const closing = instanceId;
        void service.closeView({ instanceId: closing }).catch(() => undefined);
        logger.lifecycle.info("[extension-view] closed", {
          viewId: input.viewId,
          instanceId: closing,
        });
      }
    },
  };
}
