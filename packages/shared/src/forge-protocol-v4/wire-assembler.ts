/* eslint-disable max-lines -- the ordinal, budget, validation and release of physical assembly must stay a single atomic state machine. */
// V4 incremental physical assembler: after ownership filtering it admits fragment by fragment, and produces one logical frame only after
// checksum/UTF-8/JSON/schema all pass.
import { z } from "zod";
import { PROTOCOL_V4_LIMITS } from "./core.js";
import { crc32WireBytes, decodeWireBase64 } from "./wire-binary.js";
import { measureTopicNotificationEnvelopeBytes } from "./wire-codec.js";
import type { TopicFrameDeliveryKind, TopicWireFrameCandidate } from "./wire.js";
import { WIRE_FAULT_INVALID_PAYLOAD } from "./wire-fault.js";

export interface TopicWireAssemblyFault {
  /** A missing/forged value must itself also become an owned typed fault, and in that case the purpose cannot be fabricated. */
  deliveryKind?: TopicFrameDeliveryKind;
  reasonCode: string;
  logicalFrameId: string;
  logicalFrameOrdinal: number;
  topic: string;
  subscriptionId: string;
}

export type TopicWireAssemblyEvent<F> =
  | { kind: "complete"; frame: F; deliveryKind: TopicFrameDeliveryKind }
  | { kind: "fault"; fault: TopicWireAssemblyFault };

export interface TopicWireFrameAssemblerOptions {
  maxAssemblyBytes?: number;
  maxFragments?: number;
  maxConcurrentAssemblies?: number;
  maxStagedDecodedBytes?: number;
  timeoutMs?: number;
  maxPhysicalFrameBytes?: number;
}

interface FragmentAssembly {
  deliveryKind: TopicFrameDeliveryKind;
  logicalFrameId: string;
  logicalFrameOrdinal: number;
  topic: string;
  subscriptionId: string;
  fragmentCount: number;
  logicalBytes: number;
  checksum: { algorithm: "crc32"; value: string };
  fragments: Array<Uint8Array | undefined>;
  receivedCount: number;
  decodedBytes: number;
  firstSeenAt: number;
}

interface SettledLogicalFrame {
  logicalFrameId: string;
  logicalFrameOrdinal: number;
}

type FragmentWireCandidate = Extract<TopicWireFrameCandidate, { kind: "fragment" }>;
type ValidatedFragmentWire = FragmentWireCandidate & {
  fragmentIndex: number;
  fragmentCount: number;
  logicalBytes: number;
  checksum: { algorithm: string; value: string };
  dataBase64: string;
};

const COMPLETE_WIRE_KEYS = new Set([
  "wireVersion",
  "kind",
  "deliveryKind",
  "logicalFrameId",
  "logicalFrameOrdinal",
  "topic",
  "subscriptionId",
  "frame",
]);
const FRAGMENT_WIRE_KEYS = new Set([
  "wireVersion",
  "kind",
  "deliveryKind",
  "logicalFrameId",
  "logicalFrameOrdinal",
  "topic",
  "subscriptionId",
  "fragmentIndex",
  "fragmentCount",
  "logicalBytes",
  "checksum",
  "dataBase64",
]);
const CHECKSUM_KEYS = new Set(["algorithm", "value"]);

function hasOnlyKeys(value: object, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

function parseDeliveryKind(value: unknown): TopicFrameDeliveryKind | null {
  return value === "initial" || value === "online" || value === "recovery" ? value : null;
}

function hasValidFragmentInner(wire: FragmentWireCandidate): wire is ValidatedFragmentWire {
  if (
    !hasOnlyKeys(wire, FRAGMENT_WIRE_KEYS) ||
    typeof wire.fragmentIndex !== "number" ||
    typeof wire.fragmentCount !== "number" ||
    typeof wire.logicalBytes !== "number" ||
    typeof wire.dataBase64 !== "string" ||
    typeof wire.checksum !== "object" ||
    wire.checksum === null ||
    Array.isArray(wire.checksum) ||
    !hasOnlyKeys(wire.checksum, CHECKSUM_KEYS)
  ) {
    return false;
  }
  const checksum = wire.checksum as Record<string, unknown>;
  return typeof checksum.algorithm === "string" && typeof checksum.value === "string";
}

function routeKey(topic: string, subscriptionId: string): string {
  return `${topic}\0${subscriptionId}`;
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function frameMatchesEnvelope(
  frame: unknown,
  wire: { topic: string; subscriptionId: string },
): boolean {
  if (typeof frame !== "object" || frame === null) return false;
  const value = frame as { topic?: unknown; subscriptionId?: unknown };
  return value.topic === wire.topic && value.subscriptionId === wire.subscriptionId;
}

function hardBound(value: number | undefined, maximum: number, name: string): number {
  const resolved = value ?? maximum;
  if (!Number.isFinite(resolved) || resolved <= 0) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
  return Math.min(Math.floor(resolved), maximum);
}

export class TopicWireFrameAssembler<F> {
  private readonly assemblies = new Map<string, FragmentAssembly>();
  /** The monotonic ordinal tombstone per route; unlike a bounded id LRU it does not evict and then resurrect old frames. */
  private readonly settledByRoute = new Map<string, SettledLogicalFrame>();
  private stagedDecodedBytes = 0;
  private readonly maxAssemblyBytes: number;
  private readonly maxFragments: number;
  private readonly maxConcurrentAssemblies: number;
  private readonly maxStagedDecodedBytes: number;
  private readonly timeoutMs: number;
  private readonly maxPhysicalFrameBytes: number;

  constructor(
    private readonly frameSchema: z.ZodType<F>,
    options: TopicWireFrameAssemblerOptions = {},
  ) {
    this.maxAssemblyBytes = hardBound(
      options.maxAssemblyBytes,
      PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes,
      "maxAssemblyBytes",
    );
    this.maxFragments = hardBound(
      options.maxFragments,
      PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxFragments,
      "maxFragments",
    );
    this.maxConcurrentAssemblies = hardBound(
      options.maxConcurrentAssemblies,
      PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxConcurrent,
      "maxConcurrentAssemblies",
    );
    this.maxStagedDecodedBytes = hardBound(
      options.maxStagedDecodedBytes,
      PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxStagedBytes,
      "maxStagedDecodedBytes",
    );
    this.timeoutMs = hardBound(
      options.timeoutMs,
      PROTOCOL_V4_LIMITS.logicalFrameAssemblyTimeoutMs,
      "timeoutMs",
    );
    this.maxPhysicalFrameBytes = hardBound(
      options.maxPhysicalFrameBytes,
      PROTOCOL_V4_LIMITS.maxFrameBytes,
      "maxPhysicalFrameBytes",
    );
  }

  accept(wire: TopicWireFrameCandidate, now = Date.now()): TopicWireAssemblyEvent<F>[] {
    const events = this.expire(now);
    const key = routeKey(wire.topic, wire.subscriptionId);
    if (
      !Number.isSafeInteger(wire.logicalFrameOrdinal) ||
      wire.logicalFrameOrdinal < 1
    ) {
      events.push(this.fault(wire, "proto.frameAssemblyMetadataMismatch"));
      return events;
    }

    // The ordinal eviction check must come before envelope/base64: a late old bad fragment must not release a new frame being assembled.
    const settled = this.settledByRoute.get(key);
    if (settled) {
      if (wire.logicalFrameOrdinal < settled.logicalFrameOrdinal) return events;
      if (wire.logicalFrameOrdinal === settled.logicalFrameOrdinal) {
        if (wire.logicalFrameId !== settled.logicalFrameId) {
          events.push(this.fault(wire, "proto.frameAssemblyOrdinalConflict"));
        }
        return events;
      }
    }

    const deliveryKind = parseDeliveryKind(wire.deliveryKind);
    if (deliveryKind === "recovery") {
      // accept() first expires and then accepts the current wire. If the old online one happens to time out in the same call
      // in which the first recovery fragment arrives, reporting the old fault to the consumer would close the route and lose the already accepted recovery
      // fragments. The authoritative recovery of a higher ordinal has superseded the old assembly, so that old fault is filtered;
      // if the recovery itself is bad, a typed fault carrying the recovery kind is still produced later.
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (
          event?.kind === "fault" &&
          event.fault.topic === wire.topic &&
          event.fault.subscriptionId === wire.subscriptionId &&
          event.fault.logicalFrameOrdinal < wire.logicalFrameOrdinal
        ) {
          events.splice(index, 1);
        }
      }
    }
    const current = this.assemblies.get(key);
    if (current) {
      if (wire.logicalFrameOrdinal < current.logicalFrameOrdinal) return events;
      if (wire.logicalFrameOrdinal === current.logicalFrameOrdinal) {
        if (wire.logicalFrameId !== current.logicalFrameId) {
          this.release(key, current);
          this.settle(key, current);
          events.push(this.fault(wire, "proto.frameAssemblyOrdinalConflict"));
          return events;
        }
      } else {
        this.release(key, current);
        this.settle(key, current);
        // same-sub recovery is by nature an authoritative replacement of an incomplete old frame; if the old online
        // assembly were still reported as a fault in the same batch, the decoder would fail-close and drop the complete recovery right behind it,
        // and the flight could never be closed. Only an authoritative recovery may supersede without a fault.
        if (deliveryKind !== "recovery") {
          events.push(this.fault(current, "proto.frameAssemblySuperseded"));
        }
      }
    }

    if (deliveryKind === null) {
      this.releaseAndSettle(key, wire);
      events.push(this.fault(wire, "proto.frameAssemblyMetadataMismatch"));
      return events;
    }

    if (wire.kind === "complete") {
      if (
        !hasOnlyKeys(wire, COMPLETE_WIRE_KEYS) ||
        !Object.prototype.hasOwnProperty.call(wire, "frame")
      ) {
        this.releaseAndSettle(key, wire);
        events.push(this.fault(wire, "proto.frameAssemblyMetadataMismatch"));
        return events;
      }
      if (measureTopicNotificationEnvelopeBytes(wire).maxBytes > this.maxPhysicalFrameBytes) {
        this.releaseAndSettle(key, wire);
        events.push(this.fault(wire, "proto.frameEnvelopeTooLarge"));
        return events;
      }
      const active = this.assemblies.get(key);
      if (active) {
        this.release(key, active);
        this.settle(key, active);
        events.push(this.fault(active, "proto.frameAssemblyMetadataMismatch"));
        return events;
      }
      const logicalBytes = new TextEncoder().encode(JSON.stringify(wire.frame)).byteLength;
      if (logicalBytes > this.maxAssemblyBytes) {
        this.settle(key, wire);
        events.push(this.fault(wire, "proto.frameAssemblyTooLarge"));
        return events;
      }
      if (!frameMatchesEnvelope(wire.frame, wire)) {
        this.settle(key, wire);
        events.push(this.fault(wire, "proto.frameAssemblyMetadataMismatch"));
        return events;
      }
      const parsed = this.frameSchema.safeParse(wire.frame);
      if (!parsed.success) {
        this.settle(key, wire);
        events.push(this.fault(wire, WIRE_FAULT_INVALID_PAYLOAD));
        return events;
      }
      this.settle(key, wire);
      events.push({ kind: "complete", frame: parsed.data, deliveryKind });
      return events;
    }

    if (!hasValidFragmentInner(wire)) {
      this.releaseAndSettle(key, wire);
      events.push(this.fault(wire, "proto.frameAssemblyMetadataMismatch"));
      return events;
    }
    if (measureTopicNotificationEnvelopeBytes(wire).maxBytes > this.maxPhysicalFrameBytes) {
      this.releaseAndSettle(key, wire);
      events.push(this.fault(wire, "proto.frameEnvelopeTooLarge"));
      return events;
    }

    if (wire.fragmentCount > this.maxFragments) {
      this.releaseAndSettle(key, wire);
      events.push(this.fault(wire, "proto.frameFragmentCountExceeded"));
      return events;
    }
    if (wire.logicalBytes > this.maxAssemblyBytes) {
      this.releaseAndSettle(key, wire);
      events.push(this.fault(wire, "proto.frameAssemblyTooLarge"));
      return events;
    }
    if (
      !Number.isInteger(wire.fragmentCount) ||
      wire.fragmentCount < 1 ||
      !Number.isInteger(wire.fragmentIndex) ||
      wire.fragmentIndex < 0 ||
      wire.fragmentIndex >= wire.fragmentCount ||
      !Number.isInteger(wire.logicalBytes) ||
      wire.logicalBytes < 1 ||
      wire.fragmentCount > wire.logicalBytes ||
      wire.checksum.algorithm !== "crc32" ||
      !/^[0-9a-f]{8}$/u.test(wire.checksum.value)
    ) {
      this.releaseAndSettle(key, wire);
      events.push(this.fault(wire, "proto.frameAssemblyMetadataMismatch"));
      return events;
    }

    const decoded = decodeWireBase64(wire.dataBase64);
    if (!decoded) {
      this.releaseAndSettle(key, wire);
      events.push(this.fault(wire, "proto.frameAssemblyInvalidBase64"));
      return events;
    }

    let assembly = this.assemblies.get(key);
    if (assembly) {
      if (
        assembly.fragmentCount !== wire.fragmentCount ||
        assembly.deliveryKind !== deliveryKind ||
        assembly.logicalBytes !== wire.logicalBytes ||
        assembly.checksum.algorithm !== wire.checksum.algorithm ||
        assembly.checksum.value !== wire.checksum.value
      ) {
        this.release(key, assembly);
        this.settle(key, assembly);
        events.push(this.fault(wire, "proto.frameAssemblyMetadataMismatch"));
        return events;
      }
    } else {
      if (this.assemblies.size >= this.maxConcurrentAssemblies) {
        this.settle(key, wire);
        events.push(this.fault(wire, "proto.frameAssemblyConcurrentLimit"));
        return events;
      }
      if (this.stagedDecodedBytes + decoded.byteLength > this.maxStagedDecodedBytes) {
        this.settle(key, wire);
        events.push(this.fault(wire, "proto.frameAssemblyBudgetExceeded"));
        return events;
      }
      assembly = {
        deliveryKind,
        logicalFrameId: wire.logicalFrameId,
        logicalFrameOrdinal: wire.logicalFrameOrdinal,
        topic: wire.topic,
        subscriptionId: wire.subscriptionId,
        fragmentCount: wire.fragmentCount,
        logicalBytes: wire.logicalBytes,
        checksum: { algorithm: "crc32", value: wire.checksum.value },
        fragments: Array.from(
          { length: wire.fragmentCount },
          () => undefined as Uint8Array | undefined,
        ),
        receivedCount: 0,
        decodedBytes: 0,
        firstSeenAt: now,
      };
      this.assemblies.set(key, assembly);
    }

    const previous = assembly.fragments[wire.fragmentIndex];
    if (previous) {
      if (!bytesEqual(previous, decoded)) {
        this.release(key, assembly);
        this.settle(key, assembly);
        events.push(this.fault(wire, "proto.frameAssemblyFragmentConflict"));
      }
      return events;
    }
    if (this.stagedDecodedBytes + decoded.byteLength > this.maxStagedDecodedBytes) {
      this.release(key, assembly);
      this.settle(key, assembly);
      events.push(this.fault(wire, "proto.frameAssemblyBudgetExceeded"));
      return events;
    }
    if (assembly.decodedBytes + decoded.byteLength > assembly.logicalBytes) {
      this.release(key, assembly);
      this.settle(key, assembly);
      events.push(this.fault(wire, "proto.frameAssemblyLengthMismatch"));
      return events;
    }
    assembly.fragments[wire.fragmentIndex] = decoded;
    assembly.receivedCount += 1;
    assembly.decodedBytes += decoded.byteLength;
    this.stagedDecodedBytes += decoded.byteLength;
    if (assembly.receivedCount !== assembly.fragmentCount) return events;

    this.release(key, assembly);
    if (assembly.decodedBytes !== assembly.logicalBytes) {
      this.settle(key, assembly);
      events.push(this.fault(assembly, "proto.frameAssemblyLengthMismatch"));
      return events;
    }
    const logical = new Uint8Array(assembly.decodedBytes);
    let offset = 0;
    for (const fragment of assembly.fragments) {
      if (!fragment) {
        this.settle(key, assembly);
        events.push(this.fault(assembly, "proto.frameAssemblyLengthMismatch"));
        return events;
      }
      logical.set(fragment, offset);
      offset += fragment.byteLength;
    }
    if (crc32WireBytes(logical) !== assembly.checksum.value) {
      this.settle(key, assembly);
      events.push(this.fault(assembly, "proto.frameAssemblyChecksumMismatch"));
      return events;
    }
    let json: string;
    try {
      json = new TextDecoder("utf-8", { fatal: true }).decode(logical);
    } catch {
      this.settle(key, assembly);
      events.push(this.fault(assembly, "proto.frameAssemblyInvalidUtf8"));
      return events;
    }
    let value: unknown;
    try {
      value = JSON.parse(json);
    } catch {
      this.settle(key, assembly);
      events.push(this.fault(assembly, "proto.frameAssemblyInvalidJson"));
      return events;
    }
    if (!frameMatchesEnvelope(value, assembly)) {
      this.settle(key, assembly);
      events.push(this.fault(assembly, "proto.frameAssemblyMetadataMismatch"));
      return events;
    }
    const parsed = this.frameSchema.safeParse(value);
    if (!parsed.success) {
      this.settle(key, assembly);
      events.push(this.fault(assembly, WIRE_FAULT_INVALID_PAYLOAD));
      return events;
    }
    this.settle(key, assembly);
    events.push({ kind: "complete", frame: parsed.data, deliveryKind: assembly.deliveryKind });
    return events;
  }

  expire(now = Date.now()): TopicWireAssemblyEvent<F>[] {
    const events: TopicWireAssemblyEvent<F>[] = [];
    for (const [key, assembly] of this.assemblies) {
      if (now - assembly.firstSeenAt < this.timeoutMs) continue;
      this.release(key, assembly);
      this.settle(key, assembly);
      events.push(this.fault(assembly, "proto.frameAssemblyTimedOut"));
    }
    return events;
  }

  discard(topic: string, subscriptionId: string): void {
    const key = routeKey(topic, subscriptionId);
    const assembly = this.assemblies.get(key);
    if (assembly) this.release(key, assembly);
    this.settledByRoute.delete(key);
  }

  /** After a fault release the active bytes of that route, but keep the ordinal tombstone to prevent an old replay from resurrecting. */
  abort(topic: string, subscriptionId: string): void {
    const key = routeKey(topic, subscriptionId);
    const assembly = this.assemblies.get(key);
    if (!assembly) return;
    this.release(key, assembly);
    this.settle(key, assembly);
  }

  clear(): void {
    this.assemblies.clear();
    this.settledByRoute.clear();
    this.stagedDecodedBytes = 0;
  }

  getStats(): { assemblies: number; stagedDecodedBytes: number } {
    return { assemblies: this.assemblies.size, stagedDecodedBytes: this.stagedDecodedBytes };
  }

  get nextExpiryAt(): number | null {
    let next: number | null = null;
    for (const assembly of this.assemblies.values()) {
      const expiresAt = assembly.firstSeenAt + this.timeoutMs;
      if (next === null || expiresAt < next) next = expiresAt;
    }
    return next;
  }

  private release(key: string, assembly: FragmentAssembly): void {
    if (this.assemblies.get(key) !== assembly) return;
    this.assemblies.delete(key);
    this.stagedDecodedBytes -= assembly.decodedBytes;
  }

  private settle(
    key: string,
    frame: Pick<FragmentAssembly, "logicalFrameId" | "logicalFrameOrdinal">,
  ): void {
    const previous = this.settledByRoute.get(key);
    if (previous && previous.logicalFrameOrdinal > frame.logicalFrameOrdinal) return;
    this.settledByRoute.set(key, {
      logicalFrameId: frame.logicalFrameId,
      logicalFrameOrdinal: frame.logicalFrameOrdinal,
    });
  }

  private releaseAndSettle(
    key: string,
    frame: Pick<FragmentAssembly, "logicalFrameId" | "logicalFrameOrdinal">,
  ): void {
    const active = this.assemblies.get(key);
    if (
      active &&
      active.logicalFrameOrdinal === frame.logicalFrameOrdinal &&
      active.logicalFrameId === frame.logicalFrameId
    ) {
      this.release(key, active);
    }
    this.settle(key, frame);
  }

  private fault(
    source: {
      deliveryKind?: unknown;
      logicalFrameId: string;
      logicalFrameOrdinal: number;
      topic: string;
      subscriptionId: string;
    },
    reasonCode: string,
  ): TopicWireAssemblyEvent<F> {
    const deliveryKind = parseDeliveryKind(source.deliveryKind);
    return {
      kind: "fault",
      fault: {
        ...(deliveryKind === null ? {} : { deliveryKind }),
        reasonCode,
        logicalFrameId: source.logicalFrameId,
        logicalFrameOrdinal: source.logicalFrameOrdinal,
        topic: source.topic,
        subscriptionId: source.subscriptionId,
      },
    };
  }
}
