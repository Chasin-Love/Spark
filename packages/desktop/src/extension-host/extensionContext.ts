import { randomUUID } from "node:crypto";
import {
  ExtensionError,
  isLocallyWrappedCapability,
  listCapabilities,
  scopeInputSchema,
  slotItemPatchSchema,
  slotScopeKey,
  type CapabilityContext,
  type CapabilitySubscriptionErrorListener,
  type CommandCall,
  type Disposable,
  type ExtensionCapabilityTable,
  type ExtensionContext,
  type LocallyWrappedCapabilityId,
  type ScopeInput,
  type SlotItemPatch,
  type SlotScopeKey,
  type ViewDefinition,
  type ViewServerFactory,
} from "@spark/shared/extension-host";
import type { CapabilityClient } from "#src/extension-host/capabilityClient.js";
import { formatLogArgs, hostLog } from "#src/extension-host/runtime.js";

// Per-plugin ctx (docs/plugins/extension-host.md section 7.1). The ctx and its child objects are frozen;
// all registrations and listeners hang off the extension lifecycle and are released automatically on deactivate; calls after deactivate throw disposed.

/** The slot the registry provides for a single extension; cached by the transaction during activation and effective only after success. */
export interface ExtensionContextBackend {
  readonly pluginId: string;
  readonly version: string;
  readonly rootPath: string;
  /** Plugin data directory (section 18.1 H6); created before activation. */
  readonly dataPath: string;
  isCommandDeclared(id: string): boolean;
  isSlotItemDeclared(id: string): boolean;
  isViewDeclared(id: string): boolean;
  /** Returns the unregister function. */
  registerCommand(id: string, run: (call: CommandCall) => unknown): () => void;
  /** Returns the unregister function. */
  registerView(id: string, view: ViewDefinition | ViewServerFactory): () => void;
  updateSlot(itemId: string, patch: SlotItemPatch, scopeKey: SlotScopeKey): void;
}

export interface ExtensionContextHandle {
  readonly ctx: ExtensionContext;
  readonly disposed: boolean;
  dispose(): void;
}

/**
 * Write action with request identity (section 17.3, implementation P3c-1): when the plugin does not pass a requestId, one is filled in here. Plugins that need idempotent retries pass their own,
 * and retries pass the same one. When the input is not an object, it is handed to the gateway as-is, and the capability table's schema reports invalid-input.
 */
function withRequestId(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  if ((input as { requestId?: unknown }).requestId !== undefined) return input;
  return { ...input, requestId: randomUUID() };
}

function deepFreeze<T extends object>(value: T): T {
  for (const key of Object.keys(value)) {
    const child = (value as Record<string, unknown>)[key];
    if (child && typeof child === "object" && !Object.isFrozen(child)) deepFreeze(child);
  }
  return Object.freeze(value);
}

export function createExtensionContext(
  backend: ExtensionContextBackend,
  capabilities: CapabilityClient,
): ExtensionContextHandle {
  let disposed = false;
  const owned = new Set<Disposable>();
  const assertLive = (what: string) => {
    if (disposed) throw new ExtensionError("disposed", `${what}: extension is deactivated`);
  };
  const own = (dispose: () => void): Disposable => {
    let done = false;
    const disposable: Disposable = {
      dispose() {
        if (done) return;
        done = true;
        owned.delete(disposable);
        dispose();
      },
    };
    owned.add(disposable);
    return disposable;
  };
  const log =
    (level: "info" | "warn" | "error") =>
    (...args: unknown[]) => {
      // Logging is still allowed after deactivate, so deactivate can leave a final trace; only registration-type calls are constrained by disposed.
      hostLog(level, formatLogArgs(args), backend.pluginId);
    };

  // Capability section: generated from the capability table by the same set of generic wrappers. Locally wrapped capabilities (views.open) are in the local section below.
  const namespaces: Record<string, Record<string, unknown>> = {};
  for (const [capabilityId, def] of listCapabilities()) {
    if (isLocallyWrappedCapability(capabilityId)) continue;
    const [namespace, name] = capabilityId.split(".", 2) as [string, string];
    const target = (namespaces[namespace] ??= {});
    target[name] =
      def.kind === "call"
        ? (input?: unknown) => {
            assertLive(capabilityId);
            return capabilities.call(
              backend.pluginId,
              capabilityId,
              def.requestIdentity ? withRequestId(input) : input,
            );
          }
        : (...args: unknown[]) => {
            assertLive(capabilityId);
            // A subscription with input is (input, listener, onError?); one without input is (listener, onError?) (section 17.3).
            // When the first argument is a function there is no input; the input is validated by the capability table's schema inside subscribe, without branching on the capability name.
            const withInput = typeof args[0] !== "function";
            const input = withInput ? args[0] : undefined;
            const listener = args[withInput ? 1 : 0];
            const onError = args[withInput ? 2 : 1];
            if (typeof listener !== "function") {
              throw new ExtensionError("invalid-input", `${capabilityId} expects a listener`);
            }
            if (onError !== undefined && typeof onError !== "function") {
              throw new ExtensionError(
                "invalid-input",
                `${capabilityId} onError must be a function`,
              );
            }
            const subscription = capabilities.subscribe(
              backend.pluginId,
              capabilityId,
              input,
              listener as (event: unknown) => void,
              onError as CapabilitySubscriptionErrorListener | undefined,
            );
            return own(() => subscription.dispose());
          };
  }

  const ctx = {
    extension: {
      id: backend.pluginId,
      version: backend.version,
      path: backend.rootPath,
      dataPath: backend.dataPath,
    },
    log: { info: log("info"), warn: log("warn"), error: log("error") },
    commands: {
      register(id: string, run: (call: CommandCall) => unknown): Disposable {
        assertLive("commands.register");
        if (!backend.isCommandDeclared(id)) {
          throw new ExtensionError(
            "not-declared",
            `command is not declared in the manifest: ${id}`,
          );
        }
        if (typeof run !== "function") {
          throw new ExtensionError("invalid-input", "commands.register expects a function");
        }
        return own(backend.registerCommand(id, run));
      },
    },
    slots: {
      update(itemId: string, patch: SlotItemPatch, scope?: unknown): void {
        assertLive("slots.update");
        if (!backend.isSlotItemDeclared(itemId)) {
          throw new ExtensionError(
            "not-declared",
            `slot item is not declared in the manifest: ${itemId}`,
          );
        }
        const parsedPatch = slotItemPatchSchema.safeParse(patch);
        if (!parsedPatch.success) {
          throw new ExtensionError(
            "invalid-input",
            `slots.update patch: ${parsedPatch.error.message}`,
          );
        }
        const parsedScope = scope === undefined ? undefined : scopeInputSchema.safeParse(scope);
        if (parsedScope && !parsedScope.success) {
          throw new ExtensionError(
            "invalid-input",
            `slots.update scope: ${parsedScope.error.message}`,
          );
        }
        backend.updateSlot(itemId, parsedPatch.data, slotScopeKey(parsedScope?.data));
      },
    },
    views: {
      register(id: string, view: ViewDefinition | ViewServerFactory): Disposable {
        assertLive("views.register");
        if (!backend.isViewDeclared(id)) {
          throw new ExtensionError("not-declared", `view is not declared in the manifest: ${id}`);
        }
        const helperForm =
          view &&
          typeof view === "object" &&
          typeof (view as ViewDefinition).entry === "string" &&
          ["undefined", "function"].includes(typeof (view as ViewDefinition).onDidOpen);
        if (typeof view !== "function" && !helperForm) {
          throw new ExtensionError(
            "invalid-input",
            "views.register expects a ViewDefinition with entry (and an optional onDidOpen function) or a server factory",
          );
        }
        return own(backend.registerView(id, view));
      },
      open(id: string, scope?: ScopeInput): Promise<void> {
        assertLive("views.open");
        if (!backend.isViewDeclared(id)) {
          return Promise.reject(
            new ExtensionError("not-declared", `view is not declared in the manifest: ${id}`),
          );
        }
        return capabilities
          .call(backend.pluginId, "views.open", { viewId: id, ...(scope ? { scope } : {}) })
          .then(() => undefined);
      },
    },
    ...(namespaces as CapabilityContext<
      Omit<ExtensionCapabilityTable, LocallyWrappedCapabilityId>
    >),
  } satisfies ExtensionContext;

  return {
    ctx: deepFreeze(ctx),
    get disposed() {
      return disposed;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const disposable of owned) disposable.dispose();
    },
  };
}
