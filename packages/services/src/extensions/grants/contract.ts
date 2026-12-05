import type { Event } from "@spark/rpc";
import { ServiceChannels } from "@spark/shared";
import type {
  DecideExtensionActivationInput,
  DescribeExtensionEnableInput,
  ExtensionAuditEntry,
  ExtensionEnableImpact,
  ExtensionGrantsSnapshot,
  GetExtensionRecentActionsInput,
  GrantExtensionInput,
  RevokeExtensionInput,
  SetExtensionNotificationsInput,
} from "@spark/shared/extension-host";
import { createServiceDescriptor } from "#src/descriptors.js";

// The extension authorization facade (docs/plugins/extension-host.md sections 17.7, 17.8): grant, revoke, authorization state, enable confirmation and recent actions.
// Reason for a separate channel: IExtensionsService already has 9 methods, and authorization is a group of independent intents (9 methods: P3a's five, P3b's
// decideActivation, P4's grants.request request and receipt two (section 18.1 H12), and the notification switch one (section 18.1 H8)); merged together they would exceed
// the architecture gate's cap of 12 public methods; it also makes 'who can grant permission' visible at a glance.
// The same owner as IExtensionsService (the Window Host's extensions-service), registered only on the desktop local Host,
// and not in the phone remote-control whitelist. The extension process has no entry to grant itself permission: the extension-window channel has only call and subscribe.

/** The grants.request capability asks the Renderer to pop up the authorization dialog (section 18.1 H12). */
export interface ExtensionGrantRequest {
  requestId: string;
  pluginId: string;
}

/** The Renderer replies with a receipt after the dialog ends (and after the grant call ends once confirmed). ok false means the dialog could not be popped up. */
export interface ExtensionGrantRequestAck {
  requestId: string;
  ok: boolean;
  error?: string;
}

export interface IExtensionGrantsService {
  /** Subscribe to the whole authorization state: first receive the current copy (when the grant records have not finished reading rev is 0 and there are no plugins), then receive a new copy on each change. */
  onDynamicGrants(input?: undefined): Event<ExtensionGrantsSnapshot>;
  /** The user confirms in the authorization dialog. grants must equal the tiers currently declared by the manifest, otherwise reject (the request has expired). Writes one audit row. */
  grant(input: GrantExtensionInput): Promise<void>;
  /** Revoke all of the plugin's authorization: delete the record, abort its in-flight session calls, and write one audit row. */
  revoke(input: RevokeExtensionInput): Promise<void>;
  /** Called before enabling a plugin: when another extension already holds session permission and it carries extension code, returns confirm and the holder. */
  describeEnable(input: DescribeExtensionEnableInput): Promise<ExtensionEnableImpact>;
  /** The plugin detail page 'recent actions': that plugin's most recent audit rows, newest first. Reads only the audit file, and contains no content. */
  getRecentActions(
    input: GetExtensionRecentActionsInput,
  ): Promise<{ entries: ExtensionAuditEntry[] }>;
  /**
   * The decision for 'needs confirmation' (section 17.7, P3b): for a plugin waiting for activation after a store install, allow activates it, otherwise it is recorded as not activated.
   * Rejected when the plugin is not waiting.
   */
  decideActivation(input: DecideExtensionActivationInput): Promise<void>;
  /** The detail page 'system notifications' switch (section 18.1 H8, on by default): changeable only while the notifications tier is effective. Writes one audit row. */
  setNotificationsEnabled(input: SetExtensionNotificationsInput): Promise<void>;
  /** The grants.request capability (section 18.1 H12): the extension asks the host to pop up the authorization dialog. In-flight requests of the same plugin are merged into one. */
  onDynamicGrantRequests(input?: undefined): Event<ExtensionGrantRequest>;
  /** Receipt after the dialog ends; at that point the Window Host reads the authorization state as the return of grants.request. */
  ackGrantRequest(ack: ExtensionGrantRequestAck): Promise<void>;
}

export const IExtensionGrantsService = createServiceDescriptor<IExtensionGrantsService>(
  ServiceChannels.ExtensionGrants,
);
