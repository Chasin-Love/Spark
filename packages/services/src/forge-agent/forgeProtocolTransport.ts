import type { Event, IDisposable } from "@spark/rpc";
import type { ForgeProtocolMessage } from "@spark/shared";

export type ForgeProtocolTransportKind = "stdio" | "websocket" | "memory";

export interface ForgeProtocolTransportClosedEvent {
  code?: number | null;
  signal?: NodeJS.Signals | null;
  reason?: string;
}

export interface ForgeProtocolTransport extends IDisposable {
  readonly kind: ForgeProtocolTransportKind;
  readonly onMessage: Event<ForgeProtocolMessage>;
  readonly onClose: Event<ForgeProtocolTransportClosedEvent>;
  send(message: ForgeProtocolMessage): Promise<void>;
  disposeAndWait?(options?: { deadlineAtMs?: number }): Promise<void>;
}
