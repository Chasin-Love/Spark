import { ServiceChannels } from "@spark/shared";
import type { Event } from "@spark/rpc";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * Voice input failure reasons (docs/chat/composer-voice-input.md, "Server-side failures").
 * The UI gives hints only by the classification here, and is not aware of zcode-server's raw error codes.
 */
export type VoiceInputErrorCode =
  | "network"
  /** When going through an HTTP proxy, the WS closed abnormally before started: the server's error / close frames did not reach the client */
  | "proxy"
  | "unauthorized"
  | "rate_limited"
  | "unavailable"
  | "upstream_timeout"
  | "audio_limit_exceeded"
  | "audio_too_short"
  | "failed";

export type VoiceInputEvent =
  | { attemptId: string; type: "started" }
  /** text is the complete snapshot of this recognition, replacing the previous one, not appended */
  | { attemptId: string; type: "result"; text: string }
  | { attemptId: string; type: "completed"; text: string }
  | { attemptId: string; type: "error"; code: VoiceInputErrorCode };

/**
 * The voice input service of the desktop local Host: requests an ASR ticket and forwards PCM16 audio over WebSocket.
 * Only one session at a time; a new start cancels the previous one. Registered to the renderer only on the desktop base connection.
 */
export interface IVoiceInputService {
  readonly onEvent: Event<VoiceInputEvent>;
  /** Returns immediately; the connection result is notified through onEvent's started / error */
  start(params: { attemptId: string; language: "zh-CN" | "en-US" }): Promise<void>;
  /** 16kHz mono PCM16LE; audio arriving before started is cached in order */
  sendAudio(params: { attemptId: string; chunk: Uint8Array }): Promise<void>;
  /** Ends recording and waits for completed */
  finish(params: { attemptId: string }): Promise<void>;
  /** Cancels recognition, and no more events of that attempt are emitted */
  cancel(params: { attemptId: string }): Promise<void>;
}

export const IVoiceInputService = createServiceDescriptor<IVoiceInputService>(
  ServiceChannels.VoiceInput,
);
