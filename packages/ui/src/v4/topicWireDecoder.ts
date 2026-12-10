import {
  TopicWireFrameAssembler,
  type TopicWireAssemblyEvent,
  type TopicWireAssemblyFault,
  type TopicFrameDeliveryKind,
  type TopicWireFrameCandidate,
} from "@spark/shared/forge-protocol-v4";
import { logger } from "@/logger.js";

export interface TopicWireDecoder {
  accept(wire: TopicWireFrameCandidate): void;
  /** same-sub recovery: only clears the fail-closed flag, and keeps the assembler ordinal tombstone. */
  recover(topic: string, subscriptionId: string): void;
  discard(topic: string, subscriptionId: string): void;
  clear(): void;
}

/**
 * The renderer-side physical -> logical atomic boundary. The assembler emits a logical frame only when all pieces are present
 * and validation passes; the 30s timeout is driven by a single nearest-expiry timer, avoiding a timer per piece.
 */
export function createTopicWireDecoder<F extends { topic: string; subscriptionId: string }>(
  assembler: TopicWireFrameAssembler<F>,
  deliver: (frame: F, deliveryKind: TopicFrameDeliveryKind) => void,
  onFault?: (fault: TopicWireAssemblyFault) => void,
): TopicWireDecoder {
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  const faultedRoutes = new Set<string>();
  const routeKey = (topic: string, subscriptionId: string) => `${topic}\0${subscriptionId}`;

  const handleEvents = (events: TopicWireAssemblyEvent<F>[]): void => {
    const faults = events.filter((event) => event.kind === "fault");
    const failedInBatch = new Set<string>();
    const healingRoutes = new Set<string>();
    for (const event of events) {
      if (event.kind === "complete" && event.deliveryKind === "recovery") {
        healingRoutes.add(routeKey(event.frame.topic, event.frame.subscriptionId));
      }
    }
    for (const { fault } of faults) {
      const key = routeKey(fault.topic, fault.subscriptionId);
      // assembler.accept first expires old assemblies, then handles the current wire. If the current wire is
      // a fully validated recovery of a higher ordinal, the old online timeout in the same batch is authoritatively covered by it,
      // and a fault must not be reported first and then the recovery dropped.
      if (healingRoutes.has(key)) continue;
      failedInBatch.add(key);
      faultedRoutes.add(key);
      assembler.abort(fault.topic, fault.subscriptionId);
      // Bug root cause: this used to be logger.warn, and under a production build the renderer's logger.warn is a complete
      // no-op (see isRendererProductionBuild in logger.ts). An assembly rejection is the
      // **first link** of the fail-closed chain - the later terminal state of contentRejected derives from it - but in the packaged build it writes not a single line to disk, and when users
      // report `fault.subscription.contentRejected` there is nothing to trace (that was the case on site on 2026-11-03: the dev build
      // can prove it did not fire, while the packaged build can neither confirm nor rule it out). Switch to the lifecycle channel so the packaged build keeps this diagnostic.
      logger.lifecycle.warn("v4 topic wire physical assembly rejected", {
        deliveryKind: fault.deliveryKind,
        event: "v4.topic_wire.physical_assembly.rejected",
        logicalFrameId: fault.logicalFrameId,
        logicalFrameOrdinal: fault.logicalFrameOrdinal,
        module: "ui.v4.topic_wire_decoder",
        reasonCode: fault.reasonCode,
        subscriptionId: fault.subscriptionId,
        topic: fault.topic,
      });
      onFault?.(fault);
    }
    for (const event of events) {
      if (event.kind !== "complete") continue;
      const key = routeKey(event.frame.topic, event.frame.subscriptionId);
      if (event.deliveryKind === "recovery") faultedRoutes.delete(key);
      // One accept may be [superseded fault(A), complete(A)], and the same route must
      // fail closed; but accept(B) also expires other route A along the way, so a healthy B must not be dropped by mistake because of that.
      if (failedInBatch.has(key) || faultedRoutes.has(key)) continue;
      deliver(event.frame, event.deliveryKind);
    }
  };

  const scheduleExpiry = (): void => {
    if (expiryTimer) {
      clearTimeout(expiryTimer);
      expiryTimer = null;
    }
    const nextExpiryAt = assembler.nextExpiryAt;
    if (nextExpiryAt === null) return;
    expiryTimer = setTimeout(
      () => {
        expiryTimer = null;
        handleEvents(assembler.expire(Date.now()));
        scheduleExpiry();
      },
      Math.max(0, nextExpiryAt - Date.now()),
    );
  };

  return {
    accept(wire) {
      const key = routeKey(wire.topic, wire.subscriptionId);
      if (faultedRoutes.has(key)) {
        // While a resync is in flight, a late old online fragment may still fault and close the route;
        // the real recovery would then be swallowed permanently by the old gate. deliveryKind is a publisher
        // authoritative envelope fact, so only an exact recovery can atomically release the gate, never guessed from RPC timing.
        if (wire.deliveryKind !== "recovery") return;
        faultedRoutes.delete(key);
        assembler.abort(wire.topic, wire.subscriptionId);
      }
      handleEvents(assembler.accept(wire));
      scheduleExpiry();
    },
    recover(topic, subscriptionId) {
      // faultedRoutes cannot be cleaned up by unsubscribe/discard alone: otherwise the higher ordinal of a same-sub
      // recovery would be swallowed permanently. Here only the fail-closed gate is released, and the assembler's
      // settled ordinal is kept, so a late old fragment is still dropped silently.
      faultedRoutes.delete(routeKey(topic, subscriptionId));
      assembler.abort(topic, subscriptionId);
      scheduleExpiry();
    },
    discard(topic, subscriptionId) {
      faultedRoutes.delete(routeKey(topic, subscriptionId));
      assembler.discard(topic, subscriptionId);
      scheduleExpiry();
    },
    clear() {
      faultedRoutes.clear();
      assembler.clear();
      if (expiryTimer) {
        clearTimeout(expiryTimer);
        expiryTimer = null;
      }
    },
  };
}
