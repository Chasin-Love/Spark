import { createHash, randomUUID } from "node:crypto";
import { Emitter, type Event } from "@spark/rpc";
import {
  ExtensionError,
  extensionGlobalId,
  extensionViewResourceUri,
  findStaticView,
  openViewResultSchema,
  type ExtensionStaticTable,
  type IExtensionHostChannel,
  type ResolvedScope,
  type ScopeInput,
} from "@spark/shared/extension-host";
import type { PluginSandboxHandle, PluginSandboxRegisterInput } from "@spark/shared/mcp-apps";
import { sparkMcpReadResourceResultSchema } from "@spark/shared";
import { pickHtmlResource } from "#src/plugin-ui-bridge/index.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { WorkbenchState } from "#src/extensions/workbenchState.js";
import type {
  ExtensionViewNotification,
  ExtensionViewOpenAck,
  ExtensionViewOpenRequest,
  ExtensionViewRequestInput,
  PrepareExtensionViewInput,
  PreparedExtensionView,
} from "#src/extensions/views/contract.js";

// The Window Host segment of extension views (docs/plugins/extension-host.md section 8):
// - Prepare: generate an instance id -> extension process openView -> pick the HTML and resource meta -> register the sandbox (contentKind "extension").
// - Page requests and notifications are forwarded by instance id; an instance belongs to one generation of the extension process, and all become void after a generation change.
// - views.open: via an event of IExtensionViewsService ask the Renderer to open a tab and wait for the receipt (3 asks the Renderer).

interface ViewRecord {
  gen: number;
  pluginId: string;
  viewId: string;
}

export interface ExtensionViewRelay {
  prepareView(input: PrepareExtensionViewInput): Promise<PreparedExtensionView>;
  viewRequest(input: ExtensionViewRequestInput): Promise<unknown>;
  closeView(instanceId: string): Promise<void>;
  onViewNotifications(instanceId: string): Event<ExtensionViewNotification>;
  /** A new generation connects: subscribe to the notifications of all instances of that generation. */
  attach(gen: number, host: IExtensionHostChannel): void;
  /** The extension process changes generation or disconnects: all old instances become void. */
  detach(): void;
  readonly onOpenRequests: Event<ExtensionViewOpenRequest>;
  requestOpen(pluginId: string, input: { viewId: string; scope?: ScopeInput }): Promise<undefined>;
  ackOpen(ack: ExtensionViewOpenAck): void;
  dispose(): void;
}

/** The sandbox origin and storage partition are derived from appIdentity: views of the same plugin share storage, and different plugins are isolated. */
function extensionAppIdentity(pluginId: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["extension-view", pluginId]))
    .digest("hex");
}

export function createExtensionViewRelay(deps: {
  connection(): { gen: number; host: IExtensionHostChannel } | null;
  /** View declarations are static (section 16.1), and are looked up in the Window Host's own static table. */
  staticTable(): ExtensionStaticTable | null;
  workbench: WorkbenchState;
  registerSandbox?: (input: PluginSandboxRegisterInput) => Promise<PluginSandboxHandle>;
  logger: Pick<ServiceLogger, "debug" | "info" | "warn">;
}): ExtensionViewRelay {
  const records = new Map<string, ViewRecord>();
  const notifications = new Map<string, Emitter<ExtensionViewNotification>>();
  let notificationSubscription: { dispose(): void } | null = null;
  const pendingOpens = new Map<
    string,
    { resolve(): void; reject(error: Error): void; viewId: string }
  >();
  const openRequests = new Emitter<ExtensionViewOpenRequest>({
    // The Renderer disconnects (window closed or reloaded): nobody can perform the open, and in-flight requests fail directly, not relying on a timeout.
    onDidRemoveLastListener: () => {
      for (const pending of pendingOpens.values()) {
        pending.reject(new ExtensionError("host-unavailable", "no window is listening"));
      }
      pendingOpens.clear();
    },
  });
  let openListeners = 0;
  const countedOpenRequests: Event<ExtensionViewOpenRequest> = (listener) => {
    openListeners += 1;
    const subscription = openRequests.event(listener);
    let disposed = false;
    return {
      dispose() {
        if (disposed) return;
        disposed = true;
        openListeners -= 1;
        subscription.dispose();
      },
    };
  };

  const requireRecord = (instanceId: string) => {
    const record = records.get(instanceId);
    const connection = deps.connection();
    if (!record || !connection || connection.gen !== record.gen) {
      throw new ExtensionError("host-unavailable", `view instance is not open: ${instanceId}`);
    }
    return { record, connection };
  };

  const notificationEmitter = (instanceId: string) => {
    let emitter = notifications.get(instanceId);
    if (!emitter) {
      emitter = new Emitter<ExtensionViewNotification>();
      notifications.set(instanceId, emitter);
    }
    return emitter;
  };

  const forget = (instanceId: string) => {
    records.delete(instanceId);
    notifications.get(instanceId)?.dispose();
    notifications.delete(instanceId);
  };

  /** The scope is completed by the Window Host (section 7.1): when the session is not on screen it is handed to the Renderer by App scope, to open in the focused pane. */
  const resolveScope = (scope: ScopeInput | undefined): ResolvedScope => {
    if (scope === undefined || scope === "app") return { kind: "app" };
    if ("workspace" in scope) return { kind: "workspace", workspace: scope.workspace };
    const session = deps.workbench.find(scope.sessionId);
    return session
      ? { kind: "session", workspace: session.workspace, sessionId: scope.sessionId }
      : { kind: "app" };
  };

  return {
    async prepareView(input) {
      const connection = deps.connection();
      if (!connection)
        throw new ExtensionError("host-unavailable", "extension host is not running");
      if (!deps.registerSandbox) {
        throw new ExtensionError("internal", "extension view sandbox is unavailable");
      }
      const view = findStaticView(deps.staticTable(), input.viewId);
      if (!view) throw new ExtensionError("not-declared", `view is not declared: ${input.viewId}`);
      // A view in App scope (section 18.1 H5): the scope looks only at the static table, not at the sidebar target passed from the Renderer.
      const scope: ResolvedScope = view.scope === "app" ? { kind: "app" } : input.scope;
      const instanceId = randomUUID();
      const startedAt = Date.now();
      records.set(instanceId, { gen: connection.gen, pluginId: view.pluginId, viewId: view.id });
      try {
        const opened = openViewResultSchema.parse(
          await connection.host.openView({
            instanceId,
            viewId: view.id,
            scope,
            ...(input.input ? { input: input.input } : {}),
          }),
        );
        if (deps.connection()?.gen !== connection.gen) {
          throw new ExtensionError("host-unavailable", "extension host restarted while opening");
        }
        const localViewId = view.id.slice(view.pluginId.length + 1);
        const pageUri = extensionViewResourceUri(view.pluginId, localViewId);
        // The same HTML picking and limits as the MCP App: only HTML text items are accepted, and the resource-level _meta is read for CSP and presentation hints.
        const { html, meta } = pickHtmlResource(
          sparkMcpReadResourceResultSchema.parse({
            contents: opened.contents.map((content) => ({
              uri: String(content.uri ?? ""),
              ...(typeof content.mimeType === "string" ? { mimeType: content.mimeType } : {}),
              ...(typeof content.text === "string" ? { text: content.text } : {}),
              ...(typeof content.blob === "string" ? { blob: content.blob } : {}),
              ...(content._meta && typeof content._meta === "object"
                ? { _meta: content._meta as Record<string, unknown> }
                : {}),
            })),
          }),
          pageUri,
        );
        const workspace = scope.kind === "app" ? null : scope.workspace;
        const sandbox = await deps.registerSandbox({
          contentKind: "extension",
          // A credential issued by the Window Host: appIdentity is derived per plugin, the token is the instance id, and the generation is the extension process gen.
          instance: {
            runtimeId: `extension-host:${connection.gen}`,
            generation: connection.gen,
            appIdentity: extensionAppIdentity(view.pluginId),
            token: instanceId,
          },
          ...(workspace ? { workspacePath: workspace.workspacePath } : {}),
          ...(workspace?.workspaceIdentity
            ? { workspaceIdentity: workspace.workspaceIdentity }
            : {}),
          ownerWebContentsId: input.ownerWebContentsId,
          pluginId: view.pluginId,
          scopeId: `extension-view:${instanceId}`,
          html,
          ...(meta?.csp ? { csp: meta.csp } : {}),
          ...(meta?.cspRelaxations ? { cspRelaxations: meta.cspRelaxations } : {}),
          ...(meta?.prefersBorder !== undefined ? { prefersBorder: meta.prefersBorder } : {}),
        });
        if (deps.connection()?.gen !== connection.gen) {
          throw new ExtensionError("host-unavailable", "extension host restarted while opening");
        }
        deps.logger.info(
          undefined,
          `view prepared ${view.id} instance=${instanceId} gen=${connection.gen} scope=${scope.kind}${input.input ? ` input=${input.input.kind}` : ""} sandbox=${sandbox.sandboxId} durationMs=${Date.now() - startedAt}`,
        );
        return { instanceId, gen: connection.gen, sandbox };
      } catch (error) {
        forget(instanceId);
        void connection.host.closeView({ instanceId }).catch(() => undefined);
        deps.logger.warn(undefined, `prepare view ${view.id} failed`, {
          message: error instanceof Error ? error.message : String(error),
        });
        throw error;
      }
    },
    async viewRequest(input) {
      const { connection } = requireRecord(input.instanceId);
      return connection.host.viewRequest({
        instanceId: input.instanceId,
        method: input.method,
        ...(input.params ? { params: input.params } : {}),
      });
    },
    async closeView(instanceId) {
      const record = records.get(instanceId);
      forget(instanceId);
      const connection = deps.connection();
      if (!record || !connection || connection.gen !== record.gen) return;
      await connection.host.closeView({ instanceId });
      deps.logger.info(undefined, `view closed ${record.viewId} instance=${instanceId}`);
    },
    onViewNotifications(instanceId) {
      return notificationEmitter(instanceId).event;
    },
    attach(gen, host) {
      notificationSubscription?.dispose();
      notificationSubscription = host.onDynamicViewNotifications(undefined)((notification) => {
        const record = records.get(notification.instanceId);
        if (!record || record.gen !== gen) return;
        notifications.get(notification.instanceId)?.fire({
          method: notification.method,
          ...(notification.params ? { params: notification.params } : {}),
        });
      });
    },
    detach() {
      notificationSubscription?.dispose();
      notificationSubscription = null;
      for (const instanceId of records.keys()) forget(instanceId);
    },
    onOpenRequests: countedOpenRequests,
    requestOpen(pluginId, input) {
      const viewId = extensionGlobalId(pluginId, input.viewId);
      if (openListeners === 0) {
        return Promise.reject(new ExtensionError("host-unavailable", "no window is listening"));
      }
      const scope: ResolvedScope =
        findStaticView(deps.staticTable(), viewId)?.scope === "app"
          ? { kind: "app" }
          : resolveScope(input.scope);
      const requestId = randomUUID();
      deps.logger.info(undefined, `views.open requested ${viewId} scope=${scope.kind}`);
      return new Promise<undefined>((resolve, reject) => {
        pendingOpens.set(requestId, { resolve: () => resolve(undefined), reject, viewId });
        openRequests.fire({ requestId, viewId, scope });
      });
    },
    ackOpen(ack) {
      const pending = pendingOpens.get(ack.requestId);
      if (!pending) return;
      pendingOpens.delete(ack.requestId);
      deps.logger.info(undefined, `views.open acked ${pending.viewId} ok=${ack.ok}`);
      if (ack.ok) pending.resolve();
      else
        pending.reject(
          new ExtensionError("internal", ack.error ?? "the window could not open the view"),
        );
    },
    dispose() {
      notificationSubscription?.dispose();
      for (const instanceId of records.keys()) forget(instanceId);
      openRequests.dispose();
    },
  };
}
