import { z } from "zod";
import {
  appCreateSessionInputSchema,
  appForkSessionInputSchema,
  appProjectRefSchema,
  appInterruptSessionInputSchema,
  appListProjectsInputSchema,
  appListSessionsInputSchema,
  appListSessionsResultSchema,
  appOpenSessionInputSchema,
  appReadSessionInputSchema,
  appRenameSessionInputSchema,
  appSendToSessionInputSchema,
  appSetSessionArchivedInputSchema,
  appSetSessionPinnedInputSchema,
  appWaitSessionsInputSchema,
  createSessionResultSchema,
  forkSessionResultSchema,
  listProjectsResultSchema,
  mutationResultSchema,
  openSessionResultSchema,
  readSessionResultSchema,
  sendToSessionResultSchema,
  waitSessionsResultSchema,
} from "@spark/session-control/contracts";
import { contextCompositionSchema } from "#src/forge-protocol-v4/context-composition/contract.js";
import { EXTENSION_ERROR_CODES, type ExtensionError } from "#src/extension-host/errors.js";
import {
  extensionGrantSchema,
  type CapabilityGrant,
  type ExtensionProtocolName,
} from "#src/extension-host/grants.js";
import { extensionEnvSchema } from "#src/extension-host/env.js";
import { generationMetricsSchema } from "#src/extension-host/generation.js";
import { extensionModelListSchema } from "#src/extension-host/models.js";
import {
  notificationsShowInputSchema,
  notificationsShowResultSchema,
} from "#src/extension-host/notifications.js";
import { extensionLocalIdSchema } from "#src/extension-host/manifest.js";
import {
  extensionSettingsSchema,
  extensionSettingsUpdateSchema,
} from "#src/extension-host/settings.js";
import {
  sessionConversationEventSchema,
  sessionListEventSchema,
  sessionReadRowsInputSchema,
  sessionReadRowsResultSchema,
  sessionRowsEventSchema,
  sessionTargetInputSchema,
} from "#src/extension-host/sessions.js";
import {
  sessionInteractionsEventSchema,
  sessionResolveInteractionInputSchema,
  sessionResolveInteractionResultSchema,
  sessionSetPermissionModeInputSchema,
  sessionSetPermissionModeResultSchema,
} from "#src/extension-host/interactions.js";
import { scopeInputSchema } from "#src/extension-host/slots.js";
import {
  workbenchSessionSchema,
  workbenchStartDraftInputSchema,
} from "#src/extension-host/workbench.js";

// The capability table (docs/plugins/extension-host.md section 7.2): the only definition of capabilities. A capability not in the table does not exist.
// Adding a capability changes only two places: a row here, and a handler in the Window Host's capability gateway.

export interface CapabilityDef {
  kind: "call" | "subscribe";
  /** The input schema; use z.undefined() when there is no input. */
  input: z.ZodType;
  /** The return of call, or the event of subscribe. */
  output: z.ZodType;
  /** The three backends of section 3.5. */
  backend: "service" | "pump" | "renderer";
  /**
   * The tier needed (section 17.3). none needs no authorization; other tiers must be declared in the manifest (otherwise not-declared) and granted by the user
   * (otherwise not-granted). write includes read.
   */
  grant: CapabilityGrant;
  /** Which stable projection the return value belongs to (section 17.6). When the version declared in the manifest does not match, incompatible is reported. */
  protocol?: ExtensionProtocolName;
  /**
   * The input carries a required `requestId` (idempotency key, section 17.2). The ctx type makes it optional, and the extension process's generic wrapper
   * fills in randomUUID() when the plugin did not pass one; handle it by this marker, not by branching on the capability name.
   */
  requestIdentity?: true;
}

const sessionIdSchema = z.string().min(1).max(200);

/** The key is the capability id `<namespace>.<name>`, for example `context.get`. */
export const EXTENSION_CAPABILITIES = {
  // context composition (section 9): a session not in the Renderer report, no CLI, or an old CLI all return null.
  "context.get": {
    kind: "call",
    input: z.strictObject({ sessionId: sessionIdSchema }),
    output: contextCompositionSchema.nullable(),
    backend: "pump",
    grant: "none",
  },
  // Carries only the revision; the extension calls context.get on demand.
  "context.onDidChange": {
    kind: "subscribe",
    input: z.undefined(),
    output: z.strictObject({
      sessionId: sessionIdSchema,
      revision: z.number().int().nonnegative(),
    }),
    backend: "pump",
    grant: "none",
  },
  // Generation rate (section 10): only main turn requests are counted.
  "models.onDidGenerate": {
    kind: "subscribe",
    input: z.undefined(),
    output: generationMetricsSchema,
    backend: "pump",
    grant: "none",
  },
  // Configured models (section 18.1 H9, kind 1: call an existing service): the same view as the composer model picker, with hidden providers filtered out.
  "models.list": {
    kind: "call",
    input: z.undefined(),
    output: extensionModelListSchema,
    backend: "service",
    grant: "none",
  },
  "workbench.visibleSessions": {
    kind: "call",
    input: z.undefined(),
    output: z.array(workbenchSessionSchema),
    backend: "renderer",
    grant: "none",
  },
  // The first event after subscribing is the whole list.
  "workbench.onDidChange": {
    kind: "subscribe",
    input: z.undefined(),
    output: z.strictObject({ sessions: z.array(workbenchSessionSchema) }),
    backend: "renderer",
    grant: "none",
  },
  // Asks the Renderer to open a new draft with prefilled text and waits for the receipt (section 18.1 H2): it takes the same new-task path as "Try" in the plugin marketplace, without sending automatically.
  // The receipt means the window took it over; with no window it is host-unavailable.
  "workbench.startDraft": {
    kind: "call",
    input: workbenchStartDraftInputSchema,
    output: z.undefined(),
    backend: "renderer",
    grant: "none",
  },
  // App environment (section 16.11): throws host-unavailable when the Renderer has not reported yet.
  "env.get": {
    kind: "call",
    input: z.undefined(),
    output: extensionEnvSchema,
    backend: "renderer",
    grant: "none",
  },
  // The first event after subscribing is the current value (once the Renderer has reported), and afterwards it is pushed only on change.
  "env.onDidChange": {
    kind: "subscribe",
    input: z.undefined(),
    output: extensionEnvSchema,
    backend: "renderer",
    grant: "none",
  },
  // Plugin settings (section 16.7): only for the caller's own plugin (the gateway injects the plugin id). The value is the effective user layer value, including sensitive values;
  // an old CLI without plugins/readUserOptions gives only non-sensitive values.
  "settings.get": {
    kind: "call",
    input: z.undefined(),
    output: extensionSettingsSchema,
    backend: "service",
    grant: "none",
  },
  // Pushes the current value once after this plugin's user layer settings are saved or reset successfully. No initial value is pushed after subscribing; the extension calls settings.get first.
  "settings.onDidChange": {
    kind: "subscribe",
    input: z.undefined(),
    output: extensionSettingsSchema,
    backend: "service",
    grant: "none",
  },
  // The four reads of the session facade (section 17.3, kind 1: call an existing service): the input and return use the port schema of session-control directly,
  // the same definition as the model's session control tools. The caller is of the client class (AppControlService.bindClient), with a scope consistent with the model tools:
  // all sessions of the local Host are readable, and sessions of connected sources can be listed.
  "sessions.listProjects": {
    kind: "call",
    input: appListProjectsInputSchema,
    output: listProjectsResultSchema,
    backend: "service",
    grant: "sessions.read",
    protocol: "sessions",
  },
  "sessions.listSessions": {
    kind: "call",
    input: appListSessionsInputSchema,
    output: appListSessionsResultSchema,
    backend: "service",
    grant: "sessions.read",
    protocol: "sessions",
  },
  // The body of view: "messages" is { id, role, text } (session projection v1).
  "sessions.readSession": {
    kind: "call",
    input: appReadSessionInputSchema,
    output: readSessionResultSchema,
    backend: "service",
    grant: "sessions.read",
    protocol: "sessions",
  },
  // At most 300 seconds, cannot be canceled across RPC, and is aborted only on a generation change, disconnect or authorization revoked. At most 4 at the same time per plugin.
  "sessions.waitSessions": {
    kind: "call",
    input: appWaitSessionsInputSchema,
    output: waitSessionsResultSchema,
    backend: "service",
    grant: "sessions.read",
    protocol: "sessions",
  },
  // Session read connection (section 17.5, P3b): full rows come from v4 rows/range, and the session target is resolved through the facade (the same authorization as readSession).
  "sessions.readRows": {
    kind: "call",
    input: sessionReadRowsInputSchema,
    output: sessionReadRowsResultSchema,
    backend: "service",
    grant: "sessions.read",
    protocol: "rows",
  },
  // List pump: the projection of the Window Host controller (the same as the sidebar and the phone). The first event is a snapshot, then deltas.
  "sessions.onDidChangeList": {
    kind: "subscribe",
    input: z.undefined(),
    output: sessionListEventSchema,
    backend: "pump",
    grant: "sessions.read",
    protocol: "sessions",
  },
  // Session mirror (shared among plugins per session): pushes only the revision and stage.
  "sessions.onDidChangeConversation": {
    kind: "subscribe",
    input: sessionTargetInputSchema,
    output: sessionConversationEventSchema,
    backend: "pump",
    grant: "sessions.read",
    protocol: "sessions",
  },
  // The session mirror pushes the whole row after apply: reset first, then rows; stale when an event is too large.
  "sessions.onDidChangeRows": {
    kind: "subscribe",
    input: sessionTargetInputSchema,
    output: sessionRowsEventSchema,
    backend: "pump",
    grant: "sessions.read",
    protocol: "rows",
  },
  // Answering approvals, questions and switching permission mode (section 17.12, P3e): only for sessions in plugin projects, tier sessions.write;
  // full access (yolo and "allow and switch to full access") additionally needs sessions.fullAccess, which the backend checks against the input.
  // The interaction is the v4 pendingInteraction as is (keeping only permission / userInput), so it follows protocols.rows.
  "sessions.onDidChangeInteractions": {
    kind: "subscribe",
    input: sessionTargetInputSchema,
    output: sessionInteractionsEventSchema,
    backend: "pump",
    grant: "sessions.write",
    protocol: "rows",
  },
  "sessions.resolveInteraction": {
    kind: "call",
    input: sessionResolveInteractionInputSchema,
    output: sessionResolveInteractionResultSchema,
    backend: "service",
    grant: "sessions.write",
    protocol: "rows",
    requestIdentity: true,
  },
  "sessions.setPermissionMode": {
    kind: "call",
    input: sessionSetPermissionModeInputSchema,
    output: sessionSetPermissionModeResultSchema,
    backend: "service",
    grant: "sessions.write",
    protocol: "rows",
    requestIdentity: true,
  },
  // The eight writes of the session facade (section 17.3, P3c): the plugin calls as a client-class caller, and the input and return use the port
  // schema of session-control directly. The gateway injects the source {kind:"extension", pluginId}; the write scope is consistent with the model tools (only the local Host). Each call writes one audit line.
  // Without project it goes into the plugin project (section 17.4, P3c-2): derived from the port schema, only making project optional;
  // the model's tools and the facade's port still require project, and the backend fills it in before entering the facade.
  "sessions.createSession": {
    kind: "call",
    input: appCreateSessionInputSchema.extend({
      project: appProjectRefSchema
        .optional()
        .describe(
          "A project from listProjects, replayed exactly as returned. Omit it to use the plugin's own project.",
        ),
    }),
    output: createSessionResultSchema,
    backend: "service",
    grant: "sessions.write",
    protocol: "sessions",
    requestIdentity: true,
  },
  "sessions.forkSession": {
    kind: "call",
    input: appForkSessionInputSchema,
    output: forkSessionResultSchema,
    backend: "service",
    grant: "sessions.write",
    protocol: "sessions",
    requestIdentity: true,
  },
  // May carry model (section 18.1 H10): open only to client-class callers, and the model's tool surface has no such field.
  "sessions.sendToSession": {
    kind: "call",
    input: appSendToSessionInputSchema,
    output: sendToSessionResultSchema,
    backend: "service",
    grant: "sessions.write",
    protocol: "sessions",
    requestIdentity: true,
  },
  "sessions.interruptSession": {
    kind: "call",
    input: appInterruptSessionInputSchema,
    output: mutationResultSchema,
    backend: "service",
    grant: "sessions.write",
    protocol: "sessions",
    requestIdentity: true,
  },
  "sessions.renameSession": {
    kind: "call",
    input: appRenameSessionInputSchema,
    output: mutationResultSchema,
    backend: "service",
    grant: "sessions.write",
    protocol: "sessions",
    requestIdentity: true,
  },
  // Opens a session in the window (for example taking the user to confirm an approval); it has no requestId.
  "sessions.openSession": {
    kind: "call",
    input: appOpenSessionInputSchema,
    output: openSessionResultSchema,
    backend: "service",
    grant: "sessions.write",
    protocol: "sessions",
  },
  "sessions.setSessionArchived": {
    kind: "call",
    input: appSetSessionArchivedInputSchema,
    output: mutationResultSchema,
    backend: "service",
    grant: "sessions.write",
    protocol: "sessions",
    requestIdentity: true,
  },
  "sessions.setSessionPinned": {
    kind: "call",
    input: appSetSessionPinnedInputSchema,
    output: mutationResultSchema,
    backend: "service",
    grant: "sessions.write",
    protocol: "sessions",
    requestIdentity: true,
  },
  // Writes this plugin's user layer settings (section 18.1 H1): the gateway injects the plugin id; key and value types are validated against this plugin's userConfig.
  // After success it triggers settings.onDidChange as usual via the success signal of plugin management, and this call does not wait for the notification.
  "settings.update": {
    kind: "call",
    input: extensionSettingsUpdateSchema,
    output: z.undefined(),
    backend: "service",
    grant: "none",
  },
  // Asks the host to show the authorization dialog (section 18.1 H12, kind 3: ask the Renderer): asks only about the tiers declared in this plugin's manifest; it does not show when already granted or nothing is declared.
  // Returns the tiers in effect for this plugin when the request ends; the user canceling is not an error.
  "grants.request": {
    kind: "call",
    input: z.undefined(),
    output: z.strictObject({ granted: z.array(extensionGrantSchema) }),
    backend: "renderer",
    grant: "none",
  },
  // System notification (section 18.1 H8, kind 3: ask the Renderer -> preload -> Main): needs the notifications tier. Not showing is not an error, and a reason is returned;
  // the gateway injects the plugin id, and the host prefixes the title with the plugin name.
  "notifications.show": {
    kind: "call",
    input: notificationsShowInputSchema,
    output: notificationsShowResultSchema,
    backend: "renderer",
    grant: "notifications",
  },
  // Asks the Renderer to open an extension view and waits for the receipt (section 8). The entry on ctx is ctx.views.open of the local part.
  "views.open": {
    kind: "call",
    input: z.strictObject({ viewId: extensionLocalIdSchema, scope: scopeInputSchema.optional() }),
    output: z.undefined(),
    backend: "renderer",
    grant: "none",
  },
} as const satisfies Record<string, CapabilityDef>;

/**
 * Capabilities wrapped by the local part: the entry on ctx is in ExtensionLocalContext (first checking inside the extension process whether the id is declared),
 * and is not generated automatically by the capability table.
 */
export const LOCALLY_WRAPPED_CAPABILITIES = ["views.open"] as const;
export type LocallyWrappedCapabilityId = (typeof LOCALLY_WRAPPED_CAPABILITIES)[number];

export function isLocallyWrappedCapability(id: string): id is LocallyWrappedCapabilityId {
  return (LOCALLY_WRAPPED_CAPABILITIES as readonly string[]).includes(id);
}

export type ExtensionCapabilityTable = typeof EXTENSION_CAPABILITIES;
export type CapabilityId = keyof ExtensionCapabilityTable & string;
export type CapabilityInput<K extends CapabilityId> = z.input<ExtensionCapabilityTable[K]["input"]>;
export type CapabilityOutput<K extends CapabilityId> = z.output<
  ExtensionCapabilityTable[K]["output"]
>;

export function getCapabilityDef(id: string): CapabilityDef | undefined {
  return Object.hasOwn(EXTENSION_CAPABILITIES, id)
    ? (EXTENSION_CAPABILITIES as Record<string, CapabilityDef>)[id]
    : undefined;
}

export function listCapabilities(): Array<[string, CapabilityDef]> {
  return Object.entries(EXTENSION_CAPABILITIES as Record<string, CapabilityDef>);
}

// The wire format of the two generic entries of the extension-window channel

export const capabilityCallInputSchema = z.strictObject({
  pluginId: z.string().min(1),
  capabilityId: z.string().min(1),
  // A capability without input passes undefined; across RPC via JSON this key disappears, so it is optional.
  input: z.unknown().optional(),
});
export type CapabilityCallInput = z.infer<typeof capabilityCallInputSchema>;

export const capabilitySubscribeInputSchema = capabilityCallInputSchema;
export type CapabilitySubscribeInput = CapabilityCallInput;

/**
 * The event envelope of onDynamicSubscribe (section 17.3, "subscription errors"): event is the capability's event; error ends this subscription
 * (admission rejected, backend limit, authorization revoked, etc.), after which there are no more events.
 */
export const capabilitySubscriptionMessageSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("event"), event: z.unknown() }),
  z.strictObject({
    kind: z.literal("error"),
    code: z.enum(EXTENSION_ERROR_CODES),
    message: z.string(),
  }),
]);
export type CapabilitySubscriptionMessage = z.infer<typeof capabilitySubscriptionMessageSchema>;

// Type derivation of the ctx capability part: add one row to the table and the ctx type follows automatically

export interface CapabilityDisposable {
  dispose(): void;
}

/** The error when a subscription ends (section 17.3, "subscription errors"); afterwards this listener receives no more events. */
export type CapabilitySubscriptionErrorListener = (error: ExtensionError) => void;

// A subscription with input (section 17.3) generates (input, listener, onError?) => Disposable; one without input is (listener, onError?) => Disposable.
/** An action carrying a request identity: `requestId` is optional on ctx, and the extension process fills it in (section 17.3, implementation P3c-1). */
type CallInput<D extends CapabilityDef> = D["requestIdentity"] extends true
  ? Omit<z.input<D["input"]>, "requestId"> & { requestId?: string }
  : z.input<D["input"]>;

type CapabilityMember<D extends CapabilityDef> = D["kind"] extends "call"
  ? z.input<D["input"]> extends undefined
    ? () => Promise<z.output<D["output"]>>
    : (input: CallInput<D>) => Promise<z.output<D["output"]>>
  : z.input<D["input"]> extends undefined
    ? (
        listener: (event: z.output<D["output"]>) => void,
        onError?: CapabilitySubscriptionErrorListener,
      ) => CapabilityDisposable
    : (
        input: z.input<D["input"]>,
        listener: (event: z.output<D["output"]>) => void,
        onError?: CapabilitySubscriptionErrorListener,
      ) => CapabilityDisposable;

type NamespaceOf<K extends string> = K extends `${infer NS}.${string}` ? NS : never;
type MemberOf<K extends string, NS extends string> = K extends `${NS}.${infer Name}` ? Name : never;

/** Derives the capability part of ctx from the capability table: `"context.get"` -> `ctx.context.get`. */
export type CapabilityContext<T extends Record<string, CapabilityDef>> = {
  readonly [NS in NamespaceOf<keyof T & string>]: {
    readonly [K in keyof T & string as MemberOf<K, NS>]: CapabilityMember<T[K]>;
  };
};

/**
 * The input of capability K on ctx (type package section 17.9): derived the same way as ctx members, with `requestId` optional for actions carrying a request identity.
 * A capability without input is undefined. CapabilityInput is not used: that is the input of the wire schema, where requestId is required.
 */
export type ExtensionCapabilityInput<K extends CapabilityId> = CallInput<
  ExtensionCapabilityTable[K]
>;
/** The return of capability K on ctx: for call, the value the Promise resolves to; for subscribe, the event the listener receives. */
export type ExtensionCapabilityOutput<K extends CapabilityId> = z.output<
  ExtensionCapabilityTable[K]["output"]
>;
