/**
 * Microphone PCM capture: getUserMedia -> AudioWorklet -> 16kHz mono PCM16LE, one chunk every 100ms (3200 bytes).
 *
 * The AudioContext is created directly at 16kHz and Chromium does the resampling, while the worklet only does Float32 -> Int16 and chunking.
 * The first version is enabled only on desktop (Electron/Chromium), and there is no need to be compatible with browsers that do not support custom sample rates.
 */
const SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 1600;

// The worklet must be a standalone script; loading it with a Blob URL behaves the same on desktop file:// and on the dev server.
const WORKLET_SOURCE = `
class SparkPcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(${CHUNK_SAMPLES});
    this.offset = 0;
    this.peak = 0;
    this.running = true;
    this.port.onmessage = (event) => {
      if (event.data !== "flush" || !this.running) return;
      this.running = false;
      if (this.offset > 0) this.post(this.buffer.slice(0, this.offset));
      this.port.postMessage({ type: "flushed" });
    };
  }
  post(samples) {
    const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength).slice();
    this.port.postMessage({ type: "audio", bytes, peak: this.peak }, [bytes.buffer]);
    this.peak = 0;
  }
  process(inputs) {
    if (!this.running) return false;
    const channels = inputs[0];
    if (!channels || channels.length === 0) return true;
    const length = channels[0].length;
    for (let i = 0; i < length; i++) {
      let value = 0;
      for (let c = 0; c < channels.length; c++) value += channels[c][i];
      value /= channels.length;
      const abs = value < 0 ? -value : value;
      if (abs > this.peak) this.peak = abs;
      const clamped = value > 1 ? 1 : value < -1 ? -1 : value;
      this.buffer[this.offset++] = clamped < 0 ? clamped * 32768 : clamped * 32767;
      if (this.offset === ${CHUNK_SAMPLES}) {
        this.post(this.buffer);
        this.buffer = new Int16Array(${CHUNK_SAMPLES});
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("forge-pcm-capture", SparkPcmCapture);
`;

export interface PcmCaptureStats {
  /** The peak level of this recording, with full scale being 1 */
  peak: number;
  durationMs: number;
  /** The total bytes of PCM captured this time and handed to onChunk (including the tail chunk flushed out) */
  bytes: number;
}

export interface PcmCapture {
  /** Stop capturing, emit the remaining audio, and return the statistics */
  stop(): Promise<PcmCaptureStats>;
  /** Release the device immediately, and emit no more audio */
  abort(): void;
}

export async function startPcmCapture(handlers: {
  /** chunk: 100ms PCM16; peak: the peak level of that chunk (full scale 1), used for the volume dot matrix */
  onChunk: (chunk: Uint8Array, peak: number) => void;
  /** The device was disconnected during recording (the audio track ended) */
  onEnded: () => void;
}): Promise<PcmCapture> {
  // The DOMException of getUserMedia is thrown as is, and the caller classifies it by name.
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  let released = false;
  let peak = 0;
  let samples = 0;
  const release = () => {
    if (released) return;
    released = true;
    for (const track of stream.getTracks()) track.stop();
    void context.close().catch(() => undefined);
  };
  try {
    const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "text/javascript" }));
    try {
      await context.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch (error) {
    release();
    throw error;
  }
  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, "forge-pcm-capture", {
    numberOfInputs: 1,
    numberOfOutputs: 0,
  });
  let resolveFlushed: (() => void) | null = null;
  node.port.onmessage = (
    event: MessageEvent<{ type: string; bytes?: Uint8Array; peak?: number }>,
  ) => {
    if (released) return;
    if (event.data.type === "audio" && event.data.bytes) {
      peak = Math.max(peak, event.data.peak ?? 0);
      samples += event.data.bytes.byteLength / 2;
      handlers.onChunk(event.data.bytes, event.data.peak ?? 0);
    } else if (event.data.type === "flushed") {
      resolveFlushed?.();
    }
  };
  for (const track of stream.getAudioTracks()) {
    track.addEventListener("ended", () => {
      if (!released) handlers.onEnded();
    });
  }
  source.connect(node);
  return {
    async stop() {
      if (!released) {
        const flushed = new Promise<void>((resolve) => {
          resolveFlushed = resolve;
        });
        node.port.postMessage("flush");
        await flushed;
      }
      release();
      return { peak, durationMs: (samples / SAMPLE_RATE) * 1000, bytes: samples * 2 };
    },
    abort: release,
  };
}
