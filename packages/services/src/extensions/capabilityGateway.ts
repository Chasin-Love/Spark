import type { Event, IDisposable } from "@spark/rpc";
import {
  ExtensionError,
  capabilityCallInputSchema,
  capabilitySubscribeInputSchema,
  getCapabilityDef,
  grantsCover,
  isExtensionError,
  isProtocolCompatible,
  type CapabilityDef,
  type CapabilityId,
  type CapabilityInput,
  type CapabilityOutput,
  type CapabilitySubscriptionMessage,
  type ExtensionCapabilityTable,
  type ExtensionGrant,
  type ExtensionProtocols,
  type IExtensionWindowChannel,
} from "@spark/shared/extension-host";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type {
  CapabilityCallContext,
  CapabilitySubscription,
} from "#src/extensions/capabilityTypes.js";
import type { SessionsBackend } from "#src/extensions/sessionsBackend.js";
import type { SessionReads } from "#src/extensions/sessionReads.js";
import type { SessionControls } from "#src/extensions/sessionControls.js";
import type { ContextPump } from "#src/extensions/contextPump.js";
import type { ExtensionDraftRelay } from "#src/extensions/draftRelay.js";
import type { GrantRequestRelay } from "#src/extensions/grantRequestRelay.js";
import type { NotificationRelay } from "#src/extensions/notificationRelay.js";
import type { PluginProjects } from "#src/extensions/pluginProjects.js";
import type { EnvState } from "#src/extensions/envState.js";
import type { GenerationPump } from "#src/extensions/generationPump.js";
import type { ModelsBackend } from "#src/extensions/modelsBackend.js";
import type { SettingsBackend } from "#src/extensions/settingsBackend.js";
import type { ExtensionViewRelay } from "#src/extensions/viewRelay.js";
import type { WorkbenchState } from "#src/extensions/workbenchState.js";

// Capability gateway (docs/plugins/extension-host.md sections 3.5, 7.2, 17.1): the only entry for plugins to access the App.
// After receiving call / subscribe, in order: look up the table -> validate by input -> did the manifest declare the tier (not-declared) ->
// does the declared protocol version match (incompatible) -> did the user authorize (not-granted) -> audit -> dispatch.
// Adding a capability changes only two places: add a row to the capability table in the protocol, and add an item to the handler table here.

export type { CapabilityCallContext, CapabilitySubscription };

export type CapabilityHandler<K extends CapabilityId> =
  ExtensionCapabilityTable[K]["kind"] extends "call"
    ? (input: CapabilityInput<K>, call: CapabilityCallContext) => Promise<CapabilityOutput<K>>
    : (
        input: CapabilityInput<K>,
        call: CapabilityCallContext,
      ) => CapabilitySubscription<CapabilityOutput<K>>;

/** The handler table: omitting one capability fails compilation. */
export type CapabilityHandlerMap = { [K in CapabilityId]: CapabilityHandler<K> };

/**
 * Handlers dispatch by the three backend blocks of section 3.5: (1) call an existing service (settings, sessions, models.list), (2) data pumps (context, models),
 * (3) ask the Renderer (workbench, env, views, drafts, grants.request, notifications.show).
 */
export interface CapabilityBackends {
  workbench: WorkbenchState;
  env: EnvState;
  context: ContextPump;
  generation: GenerationPump;
  models: ModelsBackend;
  views: ExtensionViewRelay;
  settings: SettingsBackend;
  sessions: SessionsBackend;
  /** The plugin project (section 17.4, P3c-2): used when createSession carries no project. */
  pluginProjects: PluginProjects;
  /** Session read connection (section 17.5, P3b): the list pump, session mirrors and readRows. */
  reads: SessionReads;
  /** Sessions in the plugin project: answer approvals and questions, switch permission mode (section 17.12, P3e). */
  controls: SessionControls;
  drafts: ExtensionDraftRelay;
  grantRequests: GrantRequestRelay;
  notifications: NotificationRelay;
}

export function createCapabilityHandlers(backends: CapabilityBackends) {
  return {
    "context.get": (input) => backends.context.get(input.sessionId),
    "context.onDidChange": () => backends.context.onDidChange,
    "models.onDidGenerate": () => backends.generation.onDidGenerate,
    "models.list": () => backends.models.list(),
    "workbench.visibleSessions": async () => backends.workbench.sessions(),
    // The first event after subscribing is the whole list (also on resubscribe), and afterwards a push happens only when the list changes.
    "workbench.onDidChange": () => (listener) => {
      listener({ sessions: backends.workbench.sessions() });
      return backends.workbench.onDidChangeSessions((sessions) => listener({ sessions }));
    },
    // Ask the Renderer to open a prefilled draft and wait for the receipt (section 18.1 H2); the plugin id is used only for log attribution.
    "workbench.startDraft": (input, call) => backends.drafts.requestStart(call.pluginId, input),
    // The language exists only in the Renderer: when it has not reported yet there is no trusted value, treated as host-unavailable (the same as views.open).
    "env.get": async () => {
      const env = backends.env.current();
      if (!env)
        throw new ExtensionError("host-unavailable", "no window has reported the app environment");
      return env;
    },
    // The first event after subscribing is the current value (when already reported), and afterwards a push happens only on change.
    "env.onDidChange": () => (listener) => {
      const env = backends.env.current();
      if (env) listener(env);
      return backends.env.onDidChange(listener);
    },
    "views.open": (input, call) => backends.views.requestOpen(call.pluginId, input),
    // Ask only about the caller's own plugin (section 18.1 H12): the plugin id comes from the gateway, not from the input.
    "grants.request": (_input, call) => backends.grantRequests.request(call.pluginId),
    // The gateway has already checked the notifications tier; the plugin id comes from the gateway (section 18.1 H8).
    "notifications.show": (input, call) => backends.notifications.show(call.pluginId, input),
    // Give only to the caller's own plugin: the plugin id comes from the gateway, not from the input (section 16.7).
    "settings.get": (_input, call) => backends.settings.get(call.pluginId),
    "settings.onDidChange": (_input, call) => backends.settings.onDidChange(call.pluginId),
    // The four reads of the session facade (section 17.3): the plugin calls as a client-type caller, using the same AppControlService as the model tools.
    "sessions.listProjects": (input, call) =>
      backends.sessions.run(call, "sessions.listProjects", (ctx, control) =>
        control.listProjects(ctx, input),
      ),
    "sessions.listSessions": (input, call) =>
      backends.sessions.run(call, "sessions.listSessions", (ctx, control) =>
        control.listSessions(ctx, input),
      ),
    "sessions.readSession": (input, call) =>
      backends.sessions.run(call, "sessions.readSession", (ctx, control) =>
        control.readSession(ctx, input),
      ),
    "sessions.waitSessions": (input, call) =>
      backends.sessions.run(call, "sessions.waitSessions", (ctx, control) =>
        control.waitSessions(ctx, input),
      ),
    // The eight writes of the session facade (section 17.3, P3c): the same backend injects the source {kind:"extension"}, and every call writes one audit row.
    // Without project, first find (or create) the plugin project, then enter the facade as an ordinary call with project (section 17.4, P3c-2).
    // Put it inside invoke: a failure to create the project is mapped by error code and written to the audit like other failures.
    // With mode (section 17.12): it can be created only in the plugin project (the same scope as switching permission mode), and full access additionally needs sessions.fullAccess.
    "sessions.createSession": (input, call) =>
      backends.sessions.run(
        call,
        "sessions.createSession",
        async (ctx, control) => {
          if (input.mode === "yolo") backends.controls.assertFullAccess(call.pluginId);
          if (input.mode && input.project) {
            const allowed = await backends.pluginProjects.projectIds(call.pluginId);
            if (!allowed.has(input.project.projectId))
              throw new ExtensionError(
                "forbidden",
                "a permission mode can only be chosen for sessions in the plugin's project",
              );
          }
          return control.createSession(ctx, {
            ...input,
            project: input.project ?? (await backends.pluginProjects.ensure(call.pluginId)),
          });
        },
        input,
      ),
    "sessions.forkSession": (input, call) =>
      backends.sessions.run(
        call,
        "sessions.forkSession",
        (ctx, control) => control.forkSession(ctx, input),
        input,
      ),
    "sessions.sendToSession": (input, call) =>
      backends.sessions.run(
        call,
        "sessions.sendToSession",
        (ctx, control) => control.sendToSession(ctx, input),
        input,
      ),
    "sessions.interruptSession": (input, call) =>
      backends.sessions.run(
        call,
        "sessions.interruptSession",
        (ctx, control) => control.interruptSession(ctx, input),
        input,
      ),
    "sessions.renameSession": (input, call) =>
      backends.sessions.run(
        call,
        "sessions.renameSession",
        (ctx, control) => control.renameSession(ctx, input),
        input,
      ),
    "sessions.openSession": (input, call) =>
      backends.sessions.run(
        call,
        "sessions.openSession",
        (ctx, control) => control.openSession(ctx, input),
        input,
      ),
    "sessions.setSessionArchived": (input, call) =>
      backends.sessions.run(
        call,
        "sessions.setSessionArchived",
        (ctx, control) => control.setSessionArchived(ctx, input),
        input,
      ),
    "sessions.setSessionPinned": (input, call) =>
      backends.sessions.run(
        call,
        "sessions.setSessionPinned",
        (ctx, control) => control.setSessionPinned(ctx, input),
        input,
      ),
    // Session read connection (section 17.5): the list comes from the controller projection, the body from the per-session shared mirror, and readRows goes through v4 rows/range.
    "sessions.readRows": (input, call) => backends.reads.readRows(call, input),
    "sessions.onDidChangeList": (_input, call) => backends.reads.onDidChangeList(call),
    "sessions.onDidChangeConversation": (input, call) =>
      backends.reads.onDidChangeConversation(call, input),
    "sessions.onDidChangeRows": (input, call) => backends.reads.onDidChangeRows(call, input),
    // Sessions in the plugin project (section 17.12): interactions and permission mode come from the same mirror; answering and switching use the same V4 commands as the UI.
    "sessions.onDidChangeInteractions": (input, call) =>
      backends.reads.onDidChangeInteractions(call, input),
    "sessions.resolveInteraction": (input, call) =>
      backends.controls.resolveInteraction(call, input),
    "sessions.setPermissionMode": (input, call) => backends.controls.setPermissionMode(call, input),
    // Write only the caller's own plugin (section 18.1 H1): the plugin id likewise comes from the gateway.
    "settings.update": (input, call) => backends.settings.update(call.pluginId, input),
  } satisfies CapabilityHandlerMap;
}

/** The two facts the gateway uses to check authorization: the manifest declaration (static table) and the user authorization (grant records). */
export interface CapabilityGrantFacts {
  /** The tiers and protocol version declared by the plugin manifest; null when the plugin is not in the static table or has no valid extension. */
  declared(
    pluginId: string,
  ): { grants: readonly ExtensionGrant[]; protocols: ExtensionProtocols } | null;
  /** Whether the user authorization covers the tier. */
  granted(pluginId: string, grant: ExtensionGrant): boolean;
  /** The manifest declaration or user authorization may have changed (static table re-read, grant, revoke): the gateway rechecks open subscriptions on this. */
  onDidChange: Event<void>;
}

/**
 * The gateway on one connection (one generation of the extension process). gen comes from the connection itself, and handlers build the fence from it, so in-flight calls of an old generation
 * are not treated as calls of the new generation after a generation change.
 */
export function createCapabilityGateway(
  handlers: CapabilityHandlerMap,
  facts: CapabilityGrantFacts,
  logger: Pick<ServiceLogger, "debug">,
  gen: number,
): IExtensionWindowChannel {
  /** Did the manifest declare the tier -> does the protocol version match -> did the user authorize. When a subscription is open, an authorization change is also rechecked by it. */
  const assertGranted = (pluginId: string, capabilityId: string, def: CapabilityDef) => {
    if (def.grant === "none") return;
    const declared = facts.declared(pluginId);
    if (!declared || !grantsCover(declared.grants, def.grant)) {
      throw new ExtensionError(
        "not-declared",
        `${capabilityId} needs ${def.grant}; declare it in extension.grants`,
      );
    }
    if (def.protocol && !isProtocolCompatible(declared.protocols, def.protocol)) {
      throw new ExtensionError(
        "incompatible",
        `${capabilityId}: extension.protocols.${def.protocol} does not match this host`,
      );
    }
    if (!facts.granted(pluginId, def.grant)) {
      throw new ExtensionError("not-granted", `${capabilityId} needs ${def.grant}`);
    }
  };
  const admit = (raw: unknown, kind: "call" | "subscribe") => {
    const parsed = (
      kind === "call" ? capabilityCallInputSchema : capabilitySubscribeInputSchema
    ).safeParse(raw);
    if (!parsed.success) throw new ExtensionError("invalid-input", parsed.error.message);
    const { pluginId, capabilityId, input } = parsed.data;
    const def = getCapabilityDef(capabilityId);
    if (!def || def.kind !== kind) {
      throw new ExtensionError("not-declared", `unknown capability: ${capabilityId}`);
    }
    const checked = def.input.safeParse(input);
    if (!checked.success) {
      throw new ExtensionError("invalid-input", `${capabilityId}: ${checked.error.message}`);
    }
    assertGranted(pluginId, capabilityId, def);
    // A call logs one debug line (without the input). The audit file of write actions is written by the session backend when the call ends (section 17.8).
    if (kind === "call") {
      logger.debug(undefined, `audit call ${capabilityId} plugin=${pluginId} gen=${gen}`);
    }
    const handler = (handlers as Record<string, unknown>)[capabilityId];
    if (typeof handler !== "function") {
      throw new ExtensionError("internal", `capability has no handler: ${capabilityId}`);
    }
    return {
      handler: handler as (input: unknown, call: CapabilityCallContext) => unknown,
      input: checked.data,
      pluginId,
      capabilityId,
      def,
    };
  };
  const toMessage = (error: unknown, capabilityId: string): CapabilitySubscriptionMessage => {
    if (isExtensionError(error)) return { kind: "error", code: error.code, message: error.message };
    // The raw error text may carry paths: only fixed wording is handed to the extension.
    return { kind: "error", code: "internal", message: `${capabilityId} failed` };
  };
  return {
    async call(raw) {
      const { handler, input, pluginId } = admit(raw, "call");
      return handler(input, { pluginId, gen });
    },
    // An event is an envelope (section 17.3 'subscription errors'): admission denied, backend fail, and authorization revoked all end this subscription with one error.
    // Previously an admission error was thrown directly, only logging one line in the extension process's RPC layer, and the extension did not receive it.
    onDynamicSubscribe(raw) {
      return (listener) => {
        const label = (() => {
          const parsed = capabilitySubscribeInputSchema.safeParse(raw);
          return parsed.success
            ? `${parsed.data.capabilityId} plugin=${parsed.data.pluginId} gen=${gen}`
            : `invalid gen=${gen}`;
        })();
        let admitted: ReturnType<typeof admit>;
        try {
          admitted = admit(raw, "subscribe");
        } catch (error) {
          const message = toMessage(error, "subscription");
          logger.debug(
            undefined,
            `subscription rejected ${label} ${message.kind === "error" ? message.code : ""}`,
          );
          listener(message);
          return { dispose() {} };
        }
        const { handler, input, pluginId, capabilityId, def } = admitted;
        let closed = false;
        let inner: IDisposable | null = null;
        let grantWatch: IDisposable | null = null;
        const close = () => {
          closed = true;
          inner?.dispose();
          inner = null;
          grantWatch?.dispose();
          grantWatch = null;
        };
        const end = (error: unknown) => {
          if (closed) return;
          close();
          const message = toMessage(error, capabilityId);
          // A subscription logs only the start and end (debug, section 17.8), not event content.
          logger.debug(
            undefined,
            `subscription ended ${label} ${message.kind === "error" ? message.code : ""}`,
          );
          listener(message);
        };
        const subscribe = handler(input, { pluginId, gen }) as CapabilitySubscription<unknown>;
        try {
          const subscription = subscribe((event) => {
            if (!closed) listener({ kind: "event", event });
          }, end);
          // The backend may fail synchronously at registration (for example over the limit): release additionally in that case.
          if (closed) subscription.dispose();
          else inner = subscription;
        } catch (error) {
          end(error);
          return { dispose() {} };
        }
        if (!closed && def.grant !== "none") {
          grantWatch = facts.onDidChange(() => {
            try {
              assertGranted(pluginId, capabilityId, def);
            } catch (error) {
              end(error);
            }
          });
        }
        if (!closed) logger.debug(undefined, `subscription open ${label}`);
        return {
          dispose() {
            if (closed) return;
            close();
            logger.debug(undefined, `subscription close ${label}`);
          },
        };
      };
    },
  };
}
