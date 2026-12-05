import {
  ExtensionError,
  getCapabilityDef,
  isExtensionError,
  type ExtensionAuditEntry,
  type ExtensionErrorCode,
  type ExtensionGrant,
} from "@spark/shared/extension-host";
import {
  SessionControlError,
  type AppSessionControl,
  type AppTrustedContext,
  type SessionControlErrorCode,
} from "@spark/session-control/contracts";
import type {
  AppControlClientBinding,
  AppControlServiceHandle,
} from "#src/app-control/contract.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { buildSessionWriteAudit } from "#src/extensions/sessionsAudit.js";

// The backend of session capabilities (docs/plugins/extension-host.md sections 17.2, 17.3, (1) call an existing service): the extension, as a client-type caller,
// calls the session-control facade, using the same AppControlService as the model's session control tools. The business layer knows only 'a trusted non-session
// client' and does not know plugins; the plugin id appears only in clientId and connectionId, for attribution (section 7.3).
//
//   gateway (table looked up, validated, declaration and authorization checked) --> run(call, capabilityId, invoke)
//       ├─ bindClient({ clientId: extension:<pluginId>, connectionId: extension-host:<gen>:<pluginId> })
//       │     assertCurrent: generation unchanged, not released, authorization still present
//       ├─ invoke(ctx, control) --> AppSessionControl (authorization, owner call, output revalidation)
//       └─ errors are mapped by name to ExtensionError; at the end check the generation and authorization again
//
// In-flight calls are registered per plugin: on a generation change or disconnect all are aborted (wait is at most 300 seconds and cannot be canceled across RPC); on authorization revoke, that plugin's are aborted.

/** The cap of waitSessions in flight at the same time per plugin (section 17.2). */
export const MAX_WAITS_PER_PLUGIN = 4;

const WAIT_CAPABILITY = "sessions.waitSessions";

/** session-control error codes are mapped by name (section 17.3); those with no corresponding extension error code go to internal. */
const SESSION_CONTROL_ERROR_CODES: Partial<Record<SessionControlErrorCode, ExtensionErrorCode>> = {
  invalid_input: "invalid-input",
  forbidden: "forbidden",
  unavailable: "unavailable",
  conflict: "conflict",
  cancelled: "cancelled",
};

export interface SessionsBackendCall {
  pluginId: string;
  /** The extension process generation the call arrived on. */
  gen: number;
}

export interface SessionsBackendDeps {
  /** The session control facade handed out by createLocalServices; when absent, session capabilities report unavailable. */
  appControl: AppControlServiceHandle | undefined;
  /** The extension process generation of the current connection; null when there is no connection. */
  currentGen(): number | null;
  /** Whether the user authorization still covers the tier (judged by the owner of the grant records). */
  covers(pluginId: string, grant: ExtensionGrant): boolean;
  /** The audit of write actions (section 17.8): one row is written when each call ends; none when absent. */
  audit?: { append(entry: Omit<ExtensionAuditEntry, "v" | "ts">): Promise<void> };
  logger: Pick<ServiceLogger, "warn">;
}

/** Supplementary fields of the audit row (section 17.12): filled by the call during execution and written into this call's audit row at the end. No content. */
export interface SessionAuditDetails {
  interactionKind?: "permission" | "userInput";
  choice?: string;
  mode?: string;
}

export interface SessionsBackend {
  /**
   * Call the facade once as the plugin's client identity. capabilityId decides the tier needed and whether it counts toward the wait cap.
   * The binding of write-tier actions carries the source {kind:"extension", pluginId} (section 17.8), and at the end one audit row is written by the input and result.
   */
  run<T>(
    call: SessionsBackendCall,
    capabilityId: string,
    invoke: (ctx: AppTrustedContext, control: AppSessionControl) => Promise<T>,
    input?: unknown,
    details?: SessionAuditDetails,
  ): Promise<T>;
  /** Authorization is revoked or narrowed: abort that plugin's in-flight calls (reported as not-granted when they end). */
  abortPlugin(pluginId: string): void;
  /** Generation change or disconnect: abort all in-flight calls. */
  abortAll(): void;
}

interface InFlight {
  controller: AbortController;
  wait: boolean;
}

export function createSessionsBackend(deps: SessionsBackendDeps): SessionsBackend {
  const inFlight = new Map<string, Set<InFlight>>();

  const register = (pluginId: string, entry: InFlight) => {
    let entries = inFlight.get(pluginId);
    if (!entries) inFlight.set(pluginId, (entries = new Set()));
    entries.add(entry);
    return () => {
      entries.delete(entry);
      if (entries.size === 0 && inFlight.get(pluginId) === entries) inFlight.delete(pluginId);
    };
  };

  const toExtensionError = (error: unknown, capabilityId: string): ExtensionError => {
    if (error instanceof ExtensionError) return error;
    if (isExtensionError(error)) return new ExtensionError(error.code, error.message);
    if (error instanceof SessionControlError) {
      const code = SESSION_CONTROL_ERROR_CODES[error.code];
      // The error messages of session-control are fixed text, containing no paths or body text, and can be handed to the extension.
      if (code) return new ExtensionError(code, error.message);
      deps.logger.warn(undefined, `${capabilityId} failed with session-control ${error.code}`);
      return new ExtensionError("internal", `${capabilityId} failed`);
    }
    // The raw error text may carry paths or remote addresses: the log records only the type, not the text.
    deps.logger.warn(
      undefined,
      `${capabilityId} failed (${error instanceof Error ? error.name : typeof error})`,
    );
    return new ExtensionError("internal", `${capabilityId} failed`);
  };

  return {
    async run(call, capabilityId, invoke, input, details) {
      const def = getCapabilityDef(capabilityId);
      const grant = def?.grant;
      if (!grant || grant === "none")
        throw new ExtensionError("internal", `${capabilityId} is not a session capability`);
      const handle = deps.appControl;
      if (!handle) throw new ExtensionError("unavailable", "session control is unavailable");
      const { pluginId, gen } = call;
      const wait = capabilityId === WAIT_CAPABILITY;
      const write = grant === "sessions.write";
      if (wait) {
        const waits = [...(inFlight.get(pluginId) ?? [])].filter((entry) => entry.wait).length;
        if (waits >= MAX_WAITS_PER_PLUGIN)
          throw new ExtensionError(
            "limit-exceeded",
            `at most ${MAX_WAITS_PER_PLUGIN} waitSessions calls may be in flight per plugin`,
          );
      }
      // At the end this function is authoritative: if the generation changed or authorization was revoked during the call, the result is no longer handed to the extension.
      const assertAllowed = () => {
        if (deps.currentGen() !== gen)
          throw new ExtensionError("cancelled", "the extension host generation changed");
        if (!deps.covers(pluginId, grant))
          throw new ExtensionError("not-granted", `${grant} is not granted`);
      };
      const entry: InFlight = { controller: new AbortController(), wait };
      const unregister = register(pluginId, entry);
      const binding: AppControlClientBinding = {
        kind: "client",
        // Unchanged across generations, and part of the idempotency key; connectionId differs per generation and is the fence.
        clientId: `extension:${pluginId}`,
        connectionId: `extension-host:${gen}:${pluginId}`,
        sourceServerId: handle.sourceServerId,
        // The source is injected only here (on the gateway side); an extension source sent from the renderer process or the phone is rejected by the connection scope.
        ...(write ? { inputSource: { kind: "extension" as const, pluginId } } : {}),
        signal: entry.controller.signal,
        assertCurrent: assertAllowed,
      };
      const startedAt = Date.now();
      const audit = (outcome: { result?: unknown; errorCode?: string }) => {
        if (!write || !deps.audit) return;
        void deps.audit.append(
          buildSessionWriteAudit({
            pluginId,
            gen,
            capability: capabilityId,
            sourceServerId: handle.sourceServerId,
            input,
            ...outcome,
            ...(details ? { details } : {}),
            durationMs: Date.now() - startedAt,
          }),
        );
      };
      try {
        assertAllowed();
        const ctx = await handle.service.bindClient(binding);
        const result = await invoke(ctx, handle.service.control);
        assertAllowed();
        audit({ result });
        return result;
      } catch (error) {
        let failure: ExtensionError;
        try {
          // A failure caused by a generation change or authorization revoke is reported by the current state (cancelled / not-granted), not by the underlying cancellation reason.
          assertAllowed();
          failure = toExtensionError(error, capabilityId);
        } catch (current) {
          failure = toExtensionError(current, capabilityId);
        }
        audit({ errorCode: failure.code });
        throw failure;
      } finally {
        unregister();
      }
    },
    abortPlugin(pluginId) {
      for (const entry of inFlight.get(pluginId) ?? []) entry.controller.abort();
    },
    abortAll() {
      for (const entries of inFlight.values()) {
        for (const entry of entries) entry.controller.abort();
      }
    },
  };
}
