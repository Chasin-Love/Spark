import type { Event } from "@spark/rpc";
import { ServiceChannels } from "@spark/shared";
import type {
  ExtensionViewInput,
  ExtensionViewRequestMethod,
  ResolvedScope,
  WorkspaceRef,
  NotificationsShowResult,
} from "@spark/shared/extension-host";
import type { PluginSandboxHandle } from "@spark/shared/mcp-apps";
import { createServiceDescriptor } from "#src/descriptors.js";

// The extension view facade (docs/plugins/extension-host.md section 8): the view channel split from IExtensionsService.
// Reason for the split: IExtensionsService has reached the architecture gate's public method cap (12), and P2's entry, settings and logs still need methods added;
// preparing a view instance, requests, notifications, closing and views.open are a group of independent intents, in a channel of their own.
// P4's workbench.startDraft (section 18.1 H2) and views.open are both 'ask the Renderer to execute and wait for a receipt', and are also placed here.
// The same owner as IExtensionsService (the Window Host's extensions-service), and likewise registered only on the desktop local Host.

/** Prepare an extension view instance (section 8): called when the Renderer's tab mounts. */
export interface PrepareExtensionViewInput {
  /** The global view id: `<pluginId>/<viewId>`. */
  viewId: string;
  /** The instance scope: the session of the sidebar's current target (a draft uses the warmed-up session), or the workspace when there is no session. */
  scope: ResolvedScope;
  /** The host window's webContents id; checked by Main when registering the sandbox. */
  ownerWebContentsId: number;
  /** The open object: carried when file.viewer opens a file (section 16.5), and the extension receives view.input. */
  input?: ExtensionViewInput;
}

export interface PreparedExtensionView {
  /** The instance id, unique on each preparation; afterwards requests, notifications and closing are all routed by it. */
  instanceId: string;
  /** The extension process generation the instance belongs to; after a generation change the instance is void and the tab is rebuilt on the new generation. */
  gen: number;
  sandbox: PluginSandboxHandle;
}

export interface ExtensionViewRequestInput {
  instanceId: string;
  method: ExtensionViewRequestMethod;
  params?: Record<string, unknown>;
}

/** Notifications the view MCP server sends to the page (resources/updated, etc.). */
export interface ExtensionViewNotification {
  method: string;
  params?: Record<string, unknown>;
}

/** views.open: the Window Host asks the Renderer to open a view tab. After opening, the Renderer replies with a receipt through ackViewOpen. */
export interface ExtensionViewOpenRequest {
  requestId: string;
  viewId: string;
  /** The completed scope; app when the session is not on screen (opened in the focused pane). */
  scope: ResolvedScope;
}

export interface ExtensionViewOpenAck {
  requestId: string;
  ok: boolean;
  error?: string;
}

/**
 * workbench.startDraft (docs/plugins/extension-host.md section 18.1 H2): the Window Host asks the Renderer to open a new draft prefilled with text
 * (the same new-task path as 'Try' in the plugin marketplace), without sending automatically. After the Renderer takes over, it replies with a receipt through ackDraftRequest.
 */
export interface ExtensionDraftRequest {
  requestId: string;
  /** The initiating plugin (log attribution). */
  pluginId: string;
  /** Prefilled text: non-empty after trimming leading and trailing whitespace, at most 4000 characters. */
  text: string;
  /** When omitted, the current workspace is used. */
  workspace?: WorkspaceRef;
}

export interface ExtensionDraftAck {
  requestId: string;
  /** The window has taken over the request (not waiting for the draft to be ready); false when a new draft cannot be created, such as for a read-only workspace. */
  ok: boolean;
  error?: string;
}

/**
 * notifications.show (docs/plugins/extension-host.md section 18.1 H8): the Window Host has checked the detail page switch and the limit,
 * and asks the Renderer to check the settings page system-notification switch and hand it via preload to Main to pop up. The Renderer replies with the result through ackNotificationRequest.
 */
export interface ExtensionNotificationRequest {
  requestId: string;
  pluginId: string;
  /** The plugin display name: the Renderer uses it to prefix the title. */
  pluginName: string;
  title: string;
  body: string;
  /** The global id of the view opened on click (already confirmed to belong to this plugin). */
  viewId?: string;
}

export interface ExtensionNotificationAck {
  requestId: string;
  result: NotificationsShowResult;
}

/**
 * The Window Host's extension view facade, which also carries requests to ask the Renderer to execute (views.open, workbench.startDraft,
 * notifications.show）。
 * Registered only on the desktop local Host: it does not enter the remote workspace RPC contract, source-settings or the phone whitelist.
 */
export interface IExtensionViewsService {
  prepareView(input: PrepareExtensionViewInput): Promise<PreparedExtensionView>;
  /** The page's MCP requests (tools/*, resources/*), passed to that instance's view MCP server. */
  viewRequest(input: ExtensionViewRequestInput): Promise<unknown>;
  /** Close an instance: called when the tab unmounts. The instance's in-flight requests fail with it. */
  closeView(input: { instanceId: string }): Promise<void>;
  onDynamicViewNotifications(input: { instanceId: string }): Event<ExtensionViewNotification>;
  /** The open request of views.open; with no subscriber views.open returns host-unavailable directly. */
  onDynamicViewOpenRequests(input?: undefined): Event<ExtensionViewOpenRequest>;
  ackViewOpen(ack: ExtensionViewOpenAck): Promise<void>;
  /** The request of workbench.startDraft; with no subscriber it returns host-unavailable directly, and when the last subscriber unsubscribes in-flight requests fail. */
  onDynamicDraftRequests(input?: undefined): Event<ExtensionDraftRequest>;
  ackDraftRequest(ack: ExtensionDraftAck): Promise<void>;
  /** The request of notifications.show (section 18.1 H8); with no subscriber it returns host-unavailable directly. */
  onDynamicNotificationRequests(input?: undefined): Event<ExtensionNotificationRequest>;
  ackNotificationRequest(ack: ExtensionNotificationAck): Promise<void>;
}

export const IExtensionViewsService = createServiceDescriptor<IExtensionViewsService>(
  ServiceChannels.ExtensionViews,
);
