import type { IDisposable } from "@spark/rpc";
import type { ExtensionError } from "@spark/shared/extension-host";

// Call types shared by the capability gateway and the backends (docs/plugins/extension-host.md sections 7.2, 17.3). Kept in a separate file so that
// backends need not depend on the gateway itself (otherwise gateway -> backend -> gateway forms a cycle).

export interface CapabilityCallContext {
  /** The calling plugin id. Used for per-plugin authorization and audit attribution, and is not a security boundary (section 7.3). */
  pluginId: string;
  /** The extension process generation the call arrived on (the gen of this connection). */
  gen: number;
}

/**
 * The return of a subscription handler: one more fail than Event, which the backend uses to end this subscription with an error (limit, target unavailable, etc., section 17.3).
 * An ordinary Event with only a listener also satisfies this type.
 */
export type CapabilitySubscription<T> = (
  listener: (event: T) => void,
  fail: (error: ExtensionError) => void,
) => IDisposable;
