/**
 * PersistentProtocol -- the reliability layer (split out of protocol.ts to keep file size in bounds).
 *
 * Adds on top of SocketProtocol:
 * - Message ACK acknowledgement
 * - Heartbeat keep-alive
 * - Replaying unacknowledged messages after reconnect (bounded: byte cap + time grace window)
 * - Congestion signals: unacknowledgedBytes watermark + onSaturated/onDrained
 *   (the frame layer's only new interface to the event layer -- the event layer pauses
 *   drain on it; dropping/degrading always happens at the channel layer before rpc; a frame accepted by send() is never dropped)
 *
 * Key: the Channel RPC layer is completely unaware of PersistentProtocol;
 * it only sees the IMessagePassingProtocol interface. That is the power of layered abstraction.
 */

import { VSBuffer } from "./buffer.js";
import { Emitter, DisposableStore } from "./foundation.js";
import {
  ChunkStream,
  HEADER_SIZE,
  ProtocolMessage,
  ProtocolMessageType,
  writeProtocolMessage,
  type ConnectionFlowControl,
  type IMessagePassingProtocol,
  type ISocket,
} from "./protocol.js";

/** PersistentProtocol tunables (v4 channel-layer patch). */
export interface PersistentProtocolOptions {
  /** Un-ACKed byte high watermark: crossing it fires onSaturated (upper layer pauses drain so coalescing absorbs). */
  saturationHighWaterMarkBytes?: number;
  /** Un-ACKed byte low watermark: falling back to it after saturation fires onDrained (upper layer resumes drain). */
  saturationLowWaterMarkBytes?: number;
  /** Replay-buffer byte cap: exceeding it abandons the protocol session (onClose); the client recovers via subscribe(base). */
  replayBufferMaxBytes?: number;
  /** Replay-buffer time grace window (ms): an oldest un-ACKed message past its age likewise abandons the session. */
  replayBufferGraceMs?: number;
}

interface UnackEntry {
  msg: ProtocolMessage;
  queuedAt: number;
}

export class PersistentProtocol implements IMessagePassingProtocol, ConnectionFlowControl {
  private readonly _onMessage = new Emitter<VSBuffer>();
  readonly onMessage = this._onMessage.event;

  private readonly _onClose = new Emitter<void>();
  readonly onClose = this._onClose.event;

  private readonly _onSocketClose = new Emitter<void>();
  readonly onSocketClose = this._onSocketClose.event;

  // Congestion signals: crossing the high watermark saturates -> onSaturated; falling to the low watermark -> onDrained.
  private readonly _onSaturated = new Emitter<void>();
  readonly onSaturated = this._onSaturated.event;

  private readonly _onDrained = new Emitter<void>();
  readonly onDrained = this._onDrained.event;

  private socket: ISocket;
  private chunkStream = new ChunkStream();
  private disposables = new DisposableStore();

  // ACK mechanism (bounded queue; entries carry enqueue time for grace-window checks)
  private outgoingMsgId = 0;
  private outgoingUnackMsg: UnackEntry[] = [];
  private incomingAckId = 0;
  private unackBytes = 0;
  private saturated = false;
  private overflowed = false;

  // Heartbeat
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private readonly KEEP_ALIVE_INTERVAL = 5000; // 5 seconds

  // ACK timeout
  private ackCheckTimer: ReturnType<typeof setInterval> | null = null;
  private readonly ACK_TIMEOUT = 20000; // Disconnect after 20 seconds without ACK
  private lastAckTime = Date.now();

  // Watermark/cap defaults: high watermark 1MiB (about the v4 single-frame cap), low watermark at 1/4 of high;
  // replay buffer 8MiB / 45s -- when the peer locks its screen or stops ACKing for long, abandon the session instead of piling memory unboundedly.
  private readonly saturationHighWaterMarkBytes: number;
  private readonly saturationLowWaterMarkBytes: number;
  private readonly replayBufferMaxBytes: number;
  private readonly replayBufferGraceMs: number;

  constructor(socket: ISocket, options: PersistentProtocolOptions = {}) {
    this.saturationHighWaterMarkBytes = options.saturationHighWaterMarkBytes ?? 1024 * 1024;
    this.saturationLowWaterMarkBytes =
      options.saturationLowWaterMarkBytes ?? Math.floor(this.saturationHighWaterMarkBytes / 4);
    this.replayBufferMaxBytes = options.replayBufferMaxBytes ?? 8 * 1024 * 1024;
    this.replayBufferGraceMs = options.replayBufferGraceMs ?? 45_000;
    this.socket = socket;
    this.bindSocket();
    this.startKeepAlive();
    this.startAckCheck();
  }

  /** Payload bytes currently unacknowledged by the peer (read-only congestion observation point). */
  get unacknowledgedBytes(): number {
    return this.unackBytes;
  }

  private bindSocket(): void {
    this.disposables.add(
      this.socket.onData((data) => {
        this.chunkStream.acceptChunk(data);
        this.readMessages();
      }),
    );

    this.disposables.add(
      this.socket.onClose(() => {
        this._onSocketClose.fire();
      }),
    );
  }

  send(buffer: VSBuffer): void {
    const msg = new ProtocolMessage(
      ProtocolMessageType.Regular,
      ++this.outgoingMsgId,
      this.incomingAckId,
      buffer,
    );
    this.outgoingUnackMsg.push({ msg, queuedAt: Date.now() });
    this.unackBytes += buffer.byteLength;
    this.writeMessage(msg);
    // Replay-buffer byte overflow -> abandon the session immediately (decided synchronously, no waiting on timers).
    if (this.unackBytes > this.replayBufferMaxBytes) {
      this.abandonSession();
      return;
    }
    // Crossing the high watermark enters saturation (edge-triggered, no repeated notifications).
    if (!this.saturated && this.unackBytes > this.saturationHighWaterMarkBytes) {
      this.saturated = true;
      this._onSaturated.fire();
    }
  }

  /**
 * Replaces the underlying socket on reconnect and replays every unacknowledged message.
 * This is why Remote mode loses no messages after a disconnect recovery.
   */
  replaceSocket(newSocket: ISocket): void {
    this.disposables.dispose();
    this.disposables = new DisposableStore();
    this.chunkStream = new ChunkStream();
    this.socket = newSocket;
    this.bindSocket();

    // Replay unacknowledged messages
    for (const entry of this.outgoingUnackMsg) {
      this.writeMessage(entry.msg);
    }
  }

  private writeMessage(msg: ProtocolMessage): void {
    this.socket.write(writeProtocolMessage(msg));
  }

  private readMessages(): void {
    while (true) {
      if (this.chunkStream.byteLength < HEADER_SIZE) {
        break;
      }

      const header = this.chunkStream.peek(HEADER_SIZE);
      if (!header) {
        break;
      }

      const type = header.readUInt8(0) as ProtocolMessageType;
      const id = header.readUInt32BE(1);
      const ack = header.readUInt32BE(5);
      const length = header.readUInt32BE(9);

      const totalFrameLength = HEADER_SIZE + length;
      if (this.chunkStream.byteLength < totalFrameLength) {
        // Both PersistentProtocol and SocketProtocol run over streaming transports,
        // so here too the full frame must arrive before the header is consumed, or fragmentation eats the message header.
        break;
      }

      this.chunkStream.skip(HEADER_SIZE);

      let body = VSBuffer.alloc(0);
      if (length > 0) {
        const readBody = this.chunkStream.read(length);
        if (!readBody) {
          throw new Error("PersistentProtocol: body should not be empty after reading the full frame length");
        }
        body = readBody;
      }

      // Handle the peer's ACK: clear the acknowledged send queue
      this.processAck(ack);

      switch (type) {
        case ProtocolMessageType.Regular:
          this.incomingAckId = id;
          this._onMessage.fire(body);
          break;
        case ProtocolMessageType.Ack:
          // Pure ACK message; only updates the acknowledgement number
          break;
        case ProtocolMessageType.KeepAlive:
          // Heartbeat; only updates the last-active time
          break;
        case ProtocolMessageType.Disconnect:
          this._onClose.fire();
          break;
      }

      this.lastAckTime = Date.now();
    }
  }

  /** Clears acknowledged messages by the peer's ACK number */
  private processAck(ack: number): void {
    while (this.outgoingUnackMsg.length > 0 && this.outgoingUnackMsg[0].msg.id <= ack) {
      const entry = this.outgoingUnackMsg.shift()!;
      this.unackBytes -= entry.msg.data.byteLength;
    }
    // Falling back to the low watermark after saturation -> onDrained (edge-triggered).
    if (this.saturated && this.unackBytes <= this.saturationLowWaterMarkBytes) {
      this.saturated = false;
      this._onDrained.fire();
    }
  }

  /**
 * Replay-buffer overflow (bytes/grace window): this protocol session can no longer continue losslessly,
 * so disconnect proactively via onClose and let the client recover with subscribe(base) semantics.
   */
  private abandonSession(): void {
    if (this.overflowed) {
      return;
    }
    this.overflowed = true;
    this.writeMessage(
      new ProtocolMessage(ProtocolMessageType.Disconnect, 0, this.incomingAckId, VSBuffer.alloc(0)),
    );
    this._onClose.fire();
  }

  private startKeepAlive(): void {
    this.keepAliveTimer = setInterval(() => {
      this.writeMessage(
        new ProtocolMessage(
          ProtocolMessageType.KeepAlive,
          0,
          this.incomingAckId,
          VSBuffer.alloc(0),
        ),
      );
    }, this.KEEP_ALIVE_INTERVAL);
  }

  private startAckCheck(): void {
    this.ackCheckTimer = setInterval(() => {
      if (this.outgoingUnackMsg.length > 0 && Date.now() - this.lastAckTime > this.ACK_TIMEOUT) {
        this._onSocketClose.fire();
      }
      // Oldest un-ACKed message past the grace window (peer locked its screen / long background) -> abandon the session.
      const oldest = this.outgoingUnackMsg[0];
      if (oldest && Date.now() - oldest.queuedAt > this.replayBufferGraceMs) {
        this.abandonSession();
      }
    }, this.ACK_TIMEOUT);
  }

  async drain(): Promise<void> {
    return this.socket.drain();
  }

  dispose(): void {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
    }
    if (this.ackCheckTimer) {
      clearInterval(this.ackCheckTimer);
    }
    this.disposables.dispose();
    this._onMessage.dispose();
    this._onClose.dispose();
    this._onSocketClose.dispose();
    this._onSaturated.dispose();
    this._onDrained.dispose();
    this.socket.dispose();
  }
}
