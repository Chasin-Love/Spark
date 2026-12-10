import {
  parseWebRemoteControlRpcTransportPayload,
  type WebRemoteControlRpcTransportFramePayload,
} from "@spark/shared";

type WireMessage = string | Buffer;
type Frame = WebRemoteControlRpcTransportFramePayload;
export const mobileRpcFrameIdentity = (frame: Frame) =>
  JSON.stringify([frame.bridgeSessionId, frame.bridgeGeneration, frame.recoveryId]);

/** E2E only: one gate per direction, preserving the order and replay semantics of real RPC frames. */
export class MobileRpcFrameGate {
  private readonly held = new Map<string, Map<number, WireMessage>>();
  private disposed = false;
  replayedHeldFrames = 0;

  constructor(
    private readonly send: (message: WireMessage) => void,
    // Logical messages belong to the bridge, not the physical connection; a new connection in the same direction reuses the case-level dedup set.
    private readonly messages = new Set<string>(),
  ) {}

  dispose(): void {
    // The old connection no longer holds sendable frames; missing data is replayed by the real transport layer on the new connection.
    this.disposed = true;
    this.held.clear();
  }

  get heldCount(): number {
    return [...this.held.values()].reduce((count, frames) => count + frames.size, 0);
  }

  firstMessage(frame: Frame): boolean {
    // The same message may be replayed when its ACK has not arrived; physical transmission count must not be treated as config command count.
    const key = JSON.stringify([mobileRpcFrameIdentity(frame), frame.messageSeq]);
    if (this.messages.has(key)) return false;
    this.messages.add(key);
    return true;
  }

  receive(message: WireMessage, shouldHold: (frame: Frame, wire: string) => boolean): void {
    if (this.disposed) return;
    const payload = parseWebRemoteControlRpcTransportPayload(
      (JSON.parse(String(message)) as { payload?: unknown }).payload,
    );
    if (payload?.forge_type !== "rpc-frame") {
      this.send(message);
      return;
    }
    const hold = shouldHold(payload, Buffer.from(payload.dataBase64, "base64").toString("utf8"));
    const key = mobileRpcFrameIdentity(payload);
    let frames = this.held.get(key);
    // Withholding a numbered frame while letting later frames through creates a physicalGap, failing the config under test with a bridge disconnect.
    if (!hold && !frames) {
      this.send(message);
      return;
    }
    if (!frames) {
      frames = new Map();
      this.held.set(key, frames);
    }
    if (frames.has(payload.seq)) this.replayedHeldFrames++;
    else frames.set(payload.seq, message);
  }

  release(): void {
    const batches = [...this.held.values()];
    this.held.clear();
    for (const frames of batches) {
      for (const [, message] of [...frames].sort(([a], [b]) => a - b)) this.send(message);
    }
  }
}
