import {
  ExtensionError,
  capabilitySubscriptionMessageSchema,
  getCapabilityDef,
  isExtensionError,
  type CapabilitySubscriptionErrorListener,
  type IExtensionWindowChannel,
} from "@spark/shared/extension-host";
import { hostLog, runAsPlugin } from "#src/extension-host/runtime.js";

// Generic wrappers for the capability section (docs/plugins/extension-host.md section 7.2):
// call is wrapped as (input) => Promise<output>; subscribe is wrapped as (listener, onError?) => Disposable.
// Subscribes to the Window Host when the first listener registers, unsubscribes when the last one is released; re-subscribes automatically after a Window Host reconnect.
// Subscription events are envelopes (section 17.3, "subscription errors"): an error ends this subscription, notifies every listener's onError, and is not re-subscribed afterwards.

interface Subscription {
  key: string;
  pluginId: string;
  capabilityId: string;
  input: unknown;
  /** Listener to its onError (undefined when not provided). */
  listeners: Map<(event: unknown) => void, CapabilitySubscriptionErrorListener | undefined>;
  remote: { dispose(): void } | null;
}

export class CapabilityClient {
  private channel: IExtensionWindowChannel | null = null;
  private readonly subscriptions = new Map<string, Subscription>();

  /** A new Window Host connected: re-subscribe capabilities that still have listeners. */
  attach(channel: IExtensionWindowChannel): void {
    this.detach();
    this.channel = channel;
    for (const subscription of this.subscriptions.values()) this.openRemote(subscription);
  }

  /** Window Host disconnected: capability calls return host-unavailable, subscriptions pause, listeners are kept. */
  detach(): void {
    this.channel = null;
    for (const subscription of this.subscriptions.values()) {
      subscription.remote?.dispose();
      subscription.remote = null;
    }
  }

  async call(pluginId: string, capabilityId: string, input: unknown): Promise<unknown> {
    const def = getCapabilityDef(capabilityId);
    if (!def || def.kind !== "call") {
      throw new ExtensionError("not-declared", `unknown capability: ${capabilityId}`);
    }
    const parsed = def.input.safeParse(input);
    if (!parsed.success) {
      throw new ExtensionError("invalid-input", `${capabilityId}: ${parsed.error.message}`);
    }
    const channel = this.channel;
    if (!channel) throw new ExtensionError("host-unavailable", "no Window Host is connected");
    try {
      return await channel.call({ pluginId, capabilityId, input: parsed.data });
    } catch (error) {
      if (isExtensionError(error)) throw new ExtensionError(error.code, error.message);
      throw new ExtensionError("internal", `${capabilityId} failed`);
    }
  }

  subscribe(
    pluginId: string,
    capabilityId: string,
    input: unknown,
    listener: (event: unknown) => void,
    onError?: CapabilitySubscriptionErrorListener,
  ): { dispose(): void } {
    const def = getCapabilityDef(capabilityId);
    if (!def || def.kind !== "subscribe") {
      throw new ExtensionError("not-declared", `unknown capability: ${capabilityId}`);
    }
    const parsed = def.input.safeParse(input);
    if (!parsed.success) {
      throw new ExtensionError("invalid-input", `${capabilityId}: ${parsed.error.message}`);
    }
    const key = JSON.stringify([pluginId, capabilityId, parsed.data ?? null]);
    let subscription = this.subscriptions.get(key);
    if (!subscription) {
      subscription = {
        key,
        pluginId,
        capabilityId,
        input: parsed.data,
        listeners: new Map(),
        remote: null,
      };
      this.subscriptions.set(key, subscription);
    }
    subscription.listeners.set(listener, onError);
    if (!subscription.remote) this.openRemote(subscription);
    const current = subscription;
    return {
      dispose: () => {
        current.listeners.delete(listener);
        if (current.listeners.size > 0) return;
        current.remote?.dispose();
        current.remote = null;
        // A subscription already ended by an error is not in the table (or the table already holds a new subscription under the same key): delete only our own.
        if (this.subscriptions.get(key) === current) this.subscriptions.delete(key);
      },
    };
  }

  private openRemote(subscription: Subscription): void {
    if (!this.channel || subscription.remote) return;
    const event = this.channel.onDynamicSubscribe({
      pluginId: subscription.pluginId,
      capabilityId: subscription.capabilityId,
      input: subscription.input,
    });
    let ended = false;
    const remote = event((raw) => {
      if (ended) return;
      const message = capabilitySubscriptionMessageSchema.safeParse(raw);
      if (!message.success) {
        hostLog(
          "warn",
          `dropped an invalid ${subscription.capabilityId} event`,
          subscription.pluginId,
        );
        return;
      }
      if (message.data.kind === "error") {
        ended = true;
        this.fail(subscription, new ExtensionError(message.data.code, message.data.message));
        return;
      }
      const payload = message.data.event;
      for (const listener of subscription.listeners.keys()) {
        try {
          runAsPlugin(subscription.pluginId, () => listener(payload));
        } catch (error) {
          hostLog(
            "error",
            `listener of ${subscription.capabilityId} threw: ${error instanceof Error ? error.message : String(error)}`,
            subscription.pluginId,
          );
        }
      }
    });
    // The error may arrive synchronously before event() returns (admission rejected): fail has already cleared remote; release it here.
    if (ended) remote.dispose();
    else subscription.remote = remote;
  }

  /**
   * A subscription ending with an error: remove it from the table (no re-subscribe after reconnect) and notify every listener's onError.
   * For listeners without onError, log one warn per plugin so the error never disappears silently.
   */
  private fail(subscription: Subscription, error: ExtensionError): void {
    subscription.remote?.dispose();
    subscription.remote = null;
    if (this.subscriptions.get(subscription.key) === subscription) {
      this.subscriptions.delete(subscription.key);
    }
    const listeners = [...subscription.listeners.values()];
    subscription.listeners.clear();
    if (listeners.every((onError) => !onError)) {
      hostLog(
        "warn",
        `subscription ${subscription.capabilityId} ended: ${error.code} ${error.message}`,
        subscription.pluginId,
      );
      return;
    }
    for (const onError of listeners) {
      if (!onError) continue;
      try {
        runAsPlugin(subscription.pluginId, () => onError(error));
      } catch (thrown) {
        hostLog(
          "error",
          `onError of ${subscription.capabilityId} threw: ${thrown instanceof Error ? thrown.message : String(thrown)}`,
          subscription.pluginId,
        );
      }
    }
  }
}
