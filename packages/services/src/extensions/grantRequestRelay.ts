import { randomUUID } from "node:crypto";
import { Emitter, type Event } from "@spark/rpc";
import {
  ExtensionError,
  type ExtensionGrant,
  type ExtensionGrantState,
} from "@spark/shared/extension-host";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type {
  ExtensionGrantRequest,
  ExtensionGrantRequestAck,
} from "#src/extensions/grants/contract.js";

// The segment of the grants.request capability in the Window Host (docs/plugins/extension-host.md section 18.1 H12, 3 ask the Renderer):
// follows the request and receipt of workbench.startDraft. When authorization is needed, an event of IExtensionGrantsService asks the Renderer to pop up the authorization dialog,
// and waits for the receipt; the receipt arrives only after the user confirms or cancels and the grant call ends, so the authorization state read at that moment already includes this result.
// When the same plugin already has a request in flight it is merged into one, and dialogs are not stacked. With no window listening it is host-unavailable directly; when the last listener
// unsubscribes, in-flight requests fail together, not relying on a timeout. A grant still goes only through IExtensionGrantsService.grant (the user confirms in the dialog).

export interface GrantRequestRelay {
  readonly onRequests: Event<ExtensionGrantRequest>;
  request(pluginId: string): Promise<{ granted: ExtensionGrant[] }>;
  ack(ack: ExtensionGrantRequestAck): void;
  dispose(): void;
}

export function createGrantRequestRelay(deps: {
  /** The owner of the authorization state (grants.json combined with the static table); undefined when the plugin neither declared nor recorded anything. */
  state(pluginId: string): ExtensionGrantState | undefined;
  logger: Pick<ServiceLogger, "info">;
}): GrantRequestRelay {
  /** Merged per plugin: the same plugin has only one in-flight dialog request at a time. */
  const pending = new Map<
    string,
    {
      requestId: string;
      promise: Promise<{ granted: ExtensionGrant[] }>;
      resolve(): void;
      reject(error: Error): void;
    }
  >();
  const current = (pluginId: string) => ({ granted: [...(deps.state(pluginId)?.granted ?? [])] });
  const failAll = (message: string) => {
    for (const entry of pending.values()) {
      entry.reject(new ExtensionError("host-unavailable", message));
    }
    pending.clear();
  };
  const requests = new Emitter<ExtensionGrantRequest>({
    onDidRemoveLastListener: () => failAll("no window is listening"),
  });
  let listeners = 0;
  const countedRequests: Event<ExtensionGrantRequest> = (listener) => {
    listeners += 1;
    const subscription = requests.event(listener);
    let disposed = false;
    return {
      dispose() {
        if (disposed) return;
        disposed = true;
        listeners -= 1;
        subscription.dispose();
      },
    };
  };

  return {
    onRequests: countedRequests,
    request(pluginId) {
      const state = deps.state(pluginId);
      // No tier declared, already granted, or the plugin is not in the static table (inactive): there is nothing to ask, so return the currently effective tiers directly.
      if (!state || state.declared.length === 0 || state.status !== "needs-consent") {
        deps.logger.info(
          undefined,
          `grants.request plugin=${pluginId} dialog=no status=${state?.status ?? "none"}`,
        );
        return Promise.resolve(current(pluginId));
      }
      const existing = pending.get(pluginId);
      if (existing) return existing.promise;
      if (listeners === 0) {
        return Promise.reject(new ExtensionError("host-unavailable", "no window is listening"));
      }
      const requestId = randomUUID();
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<void>((done, fail) => {
        resolve = done;
        reject = fail;
      }).then(() => current(pluginId));
      pending.set(pluginId, { requestId, promise, resolve, reject });
      deps.logger.info(undefined, `grants.request plugin=${pluginId} dialog=yes`);
      requests.fire({ requestId, pluginId });
      return promise;
    },
    ack(ack) {
      for (const [pluginId, entry] of pending) {
        if (entry.requestId !== ack.requestId) continue;
        pending.delete(pluginId);
        deps.logger.info(
          undefined,
          `grants.request acked plugin=${pluginId} ok=${ack.ok} granted=${current(pluginId).granted.join(",") || "none"}`,
        );
        // A failed receipt (the window could not pop up the dialog) is handled as host unavailable; a user cancellation is not a failure.
        if (ack.ok) entry.resolve();
        else
          entry.reject(
            new ExtensionError("host-unavailable", ack.error ?? "the window could not ask"),
          );
        return;
      }
    },
    dispose() {
      failAll("extensions service disposed");
      requests.dispose();
    },
  };
}
