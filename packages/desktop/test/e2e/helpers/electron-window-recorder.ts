import { randomUUID } from "node:crypto";
import { copyFile, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { runElectronRecordingCommand, runWithTimeout } from "./electron-window-recorder-timeout.js";

export const ELECTRON_WINDOW_RECORDING_CAPTURE_MODE = "electron_capture_page";

const DEFAULT_CAPTURE_TIMEOUT_MS = 5_000;
const DEFAULT_ENCODE_TIMEOUT_MS = 30_000;
const DEFAULT_STOP_TIMEOUT_MS = 45_000;
const MAX_RECORDING_TIMEOUT_MS = 5 * 60_000;

export interface ElectronWindowRecordingResult {
  captureError?: string;
  captureMode: typeof ELECTRON_WINDOW_RECORDING_CAPTURE_MODE;
  frameCount: number;
  videoPath: string;
}

export interface EncodeElectronWindowVideoInput {
  ffmpegPath: string;
  framePaths: string[];
  frameRate: number;
  outputPath: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface StartElectronWindowRecordingOptions {
  browser?: WebdriverIO.Browser;
  captureFrame?: () => Promise<Buffer>;
  /** The maximum wait for a single capturePage request. */
  captureTimeoutMs?: number;
  cleanupFrames?: boolean;
  encodeVideo?: (input: EncodeElectronWindowVideoInput) => Promise<void>;
  /** The maximum wait for ffmpeg or a custom encoder. */
  encodeTimeoutMs?: number;
  ffmpegPath?: string;
  frameDir?: string;
  frameIntervalMs?: number;
  outputPath?: string;
  /** The time to keep collecting before returning the recording session, preserving frames from before the test actions happen. */
  preRollDurationMs?: number;
  /** stop()'s total budget from the last frame to encoding completion. */
  stopTimeoutMs?: number;
}

export interface StopElectronWindowRecordingOptions {
  /** The time to keep collecting after the test ends, preserving async UI wrap-up as failure evidence. */
  tailDurationMs?: number;
  /** Overrides the session-level stop total budget. */
  timeoutMs?: number;
}

export interface ElectronWindowRecordingSession {
  captureMode: typeof ELECTRON_WINDOW_RECORDING_CAPTURE_MODE;
  discard: () => Promise<void>;
  stop: (options?: StopElectronWindowRecordingOptions) => Promise<ElectronWindowRecordingResult>;
  videoPath: string;
}

/** The screen recorder encoder's default path; same resolution order as startElectronWindowRecording. */
export function resolveElectronRecordingFfmpegPath(ffmpegPath?: string): string {
  return ffmpegPath?.trim() || process.env.SPARK_E2E_FFMPEG_PATH?.trim() || "ffmpeg";
}

/**
 * Judge recorder encoder availability: `ffmpeg -version` must exit 0 within the timeout.
 * Fix reason: a formal case on a runner without ffmpeg reports spawn ENOENT when encoding at stop(), recording an evidence-only
 * recording failure as a behavior failure; the caller probes first, skipping recording when unavailable while keeping all behavior assertions.
 * A successful spawn alone is not enough: a program that starts but is broken, mismatched or policy-denied also fails at the encoding stage,
 * so the encoding command's executor is reused, judging uniformly by exit code, startup error and timeout.
 */
export async function isElectronRecordingEncoderAvailable(ffmpegPath?: string): Promise<boolean> {
  try {
    await runElectronRecordingCommand(
      resolveElectronRecordingFfmpegPath(ffmpegPath),
      ["-version"],
      {
        timeoutMs: 10_000,
      },
    );
    return true;
  } catch {
    return false;
  }
}

export async function startElectronWindowRecording(
  options: StartElectronWindowRecordingOptions = {},
): Promise<ElectronWindowRecordingSession> {
  const outputPath = resolveElectronRecordingOutputPath(options.outputPath);
  const frameDir = resolve(
    options.frameDir ?? join(tmpdir(), `forge-electron-recording-${randomUUID()}`),
  );
  const frameIntervalMs = normalizeFrameIntervalMs(options.frameIntervalMs);
  const preRollDurationMs = normalizePreRollDurationMs(options.preRollDurationMs);
  const captureTimeoutMs = normalizeRecordingTimeoutMs(
    options.captureTimeoutMs,
    DEFAULT_CAPTURE_TIMEOUT_MS,
  );
  const encodeTimeoutMs = normalizeRecordingTimeoutMs(
    options.encodeTimeoutMs,
    DEFAULT_ENCODE_TIMEOUT_MS,
  );
  const configuredStopTimeoutMs = normalizeRecordingTimeoutMs(
    options.stopTimeoutMs,
    DEFAULT_STOP_TIMEOUT_MS,
  );
  const frameRate = Math.max(1, Math.round(1000 / frameIntervalMs));
  const ffmpegPath = resolveElectronRecordingFfmpegPath(options.ffmpegPath);
  const captureFrame = options.captureFrame ?? (() => captureElectronWindowFrame(options.browser));
  const encodeVideo = options.encodeVideo ?? encodeElectronWindowVideo;
  const cleanupFrames = options.cleanupFrames ?? true;
  const capturedFrames: Array<{ capturedAt: number; path: string }> = [];
  let startedAt = Date.now();
  let stopped = false;
  let pendingCapture: Promise<void> | null = null;
  let captureErrorCount = 0;
  let firstCaptureError: unknown;

  await mkdir(frameDir, { recursive: true });

  const captureOnce = async () => {
    if (stopped || pendingCapture) {
      return pendingCapture;
    }
    pendingCapture = (async () => {
      try {
        // Fix reason: when the window crashes or DevTools disconnects, capturePage may never return; a single frame must
        // have its own cap, otherwise discard/stop wait forever on the same pendingCapture.
        const frame = await runWithTimeout(
          captureFrame,
          captureTimeoutMs,
          "Electron window frame capture",
        );
        if (stopped) {
          return;
        }
        const framePath = join(
          frameDir,
          `captured-${String(capturedFrames.length + 1).padStart(6, "0")}.png`,
        );
        await writeFile(framePath, frame);
        capturedFrames.push({ capturedAt: Date.now(), path: framePath });
      } catch (error) {
        firstCaptureError ??= error;
        captureErrorCount += 1;
      } finally {
        pendingCapture = null;
      }
    })();
    return pendingCapture;
  };

  await captureOnce();
  if (capturedFrames.length === 0) {
    throw asError(firstCaptureError, "Electron window recording could not capture the first frame");
  }
  startedAt = Date.now();

  const timer = setInterval(() => {
    void captureOnce();
  }, frameIntervalMs);

  if (preRollDurationMs > 0) {
    await waitFor(preRollDurationMs);
  }

  return {
    captureMode: ELECTRON_WINDOW_RECORDING_CAPTURE_MODE,
    videoPath: outputPath,
    async discard() {
      stopped = true;
      clearInterval(timer);
      const capture = pendingCapture;
      if (capture) {
        await runWithTimeout(
          () => capture,
          captureTimeoutMs,
          "Electron window pending capture discard",
        ).catch(() => undefined);
      }
      // Fix reason: a failure recording collects frames at case start; if a passed case still calls stop, it pointlessly
      // starts ffmpeg encoding. discard only reclaims frames and possibly leftover output files, so passing cases produce no video.
      await Promise.all([
        rm(frameDir, { force: true, recursive: true }),
        rm(outputPath, { force: true }),
      ]);
    },
    async stop(stopOptions = {}) {
      const tailDurationMs = normalizeTailDurationMs(stopOptions.tailDurationMs);
      const stopTimeoutMs = normalizeRecordingTimeoutMs(
        stopOptions.timeoutMs,
        configuredStopTimeoutMs,
      );
      const stopController = new AbortController();

      try {
        return await runWithTimeout(
          async () => {
            if (tailDurationMs > 0) {
              await waitFor(tailDurationMs, stopController.signal);
            }
            await captureOnce();
            stopped = true;
            clearInterval(timer);
            const capture = pendingCapture;
            if (capture) {
              await capture;
            }
            if (capturedFrames.length === 0) {
              throw asError(firstCaptureError, "Electron window recording captured no frames");
            }
            // Fix reason: capturePage is an async CDP request, and slow frames get skipped by the sampler. The encoder previously computed
            // duration from actual frame count, so a long case could be compressed to about 1 second for only getting the first frame. Generating a continuous timeline by real wall-clock
            // time and reusing the nearest frame for missing samples lets the video cover the whole case.
            const framePaths = await materializeRecordingTimeline({
              capturedFrames,
              frameDir,
              frameIntervalMs,
              startedAt,
              stoppedAt: Date.now(),
            });
            await mkdir(dirname(outputPath), { recursive: true });
            await runWithTimeout(
              () =>
                encodeVideo({
                  ffmpegPath,
                  framePaths: [...framePaths],
                  frameRate,
                  outputPath,
                  signal: stopController.signal,
                  timeoutMs: encodeTimeoutMs,
                }),
              encodeTimeoutMs,
              "Electron window video encoding",
              (error) => stopController.abort(error),
            );
            const outputStats = await stat(outputPath);
            if (outputStats.size <= 0) {
              throw new Error(`Electron window recording produced an empty video: ${outputPath}`);
            }
            if (cleanupFrames) {
              await rm(frameDir, { force: true, recursive: true });
            }
            return {
              captureError:
                captureErrorCount > 0
                  ? `${captureErrorCount} frame capture request(s) failed: ${asError(firstCaptureError, "unknown capture error").message}`
                  : undefined,
              captureMode: ELECTRON_WINDOW_RECORDING_CAPTURE_MODE,
              frameCount: framePaths.length,
              videoPath: outputPath,
            };
          },
          stopTimeoutMs,
          "Electron window recording stop",
          (error) => stopController.abort(error),
        );
      } finally {
        // Fix reason: after the total budget expires, new frame collection must stop even if the underlying CDP promise has not settled,
        // letting WDIO afterTest proceed to resource cleanup and summary writing.
        stopped = true;
        clearInterval(timer);
      }
    },
  };
}

export function buildElectronRecordingFfmpegArgs(input: EncodeElectronWindowVideoInput): string[] {
  const firstFramePath = input.framePaths[0];
  if (!firstFramePath) {
    throw new Error("Electron window recording cannot encode without frames");
  }
  return [
    "-y",
    "-framerate",
    String(input.frameRate),
    "-i",
    join(dirname(firstFramePath), "frame-%06d.png"),
    "-vf",
    "scale=trunc(iw/2)*2:trunc(ih/2)*2",
    "-c:v",
    "libvpx-vp9",
    "-pix_fmt",
    "yuv420p",
    "-deadline",
    "realtime",
    "-cpu-used",
    "5",
    input.outputPath,
  ];
}

async function captureElectronWindowFrame(
  maybeBrowser: WebdriverIO.Browser | undefined,
): Promise<Buffer> {
  const sessionBrowser =
    maybeBrowser ?? (globalThis as typeof globalThis & { browser?: WebdriverIO.Browser }).browser;
  if (!sessionBrowser?.electron) {
    throw new Error("Electron window recording requires a WDIO Electron browser session");
  }
  const pngBase64 = await sessionBrowser.electron.execute(async (electron) => {
    const windows = electron.BrowserWindow.getAllWindows()
      .filter((win) => !win.isDestroyed())
      .sort((left, right) => Number(right.isFocused()) - Number(left.isFocused()));
    const target = windows.find((win) => win.isVisible()) ?? windows[0];
    if (!target) {
      throw new Error("No Electron BrowserWindow is available for recording");
    }
    const image = await target.webContents.capturePage();
    if (image.isEmpty()) {
      throw new Error("Electron BrowserWindow capturePage returned an empty image");
    }
    return image.toPNG().toString("base64");
  });
  return Buffer.from(String(pngBase64), "base64");
}

async function encodeElectronWindowVideo(input: EncodeElectronWindowVideoInput): Promise<void> {
  await runElectronRecordingCommand(input.ffmpegPath, buildElectronRecordingFfmpegArgs(input), {
    signal: input.signal,
    timeoutMs: input.timeoutMs,
  });
}

function normalizeFrameIntervalMs(value: number | undefined): number {
  if (!Number.isFinite(value) || !value) {
    return 500;
  }
  return Math.max(100, Math.round(value));
}

function normalizeTailDurationMs(value: number | undefined): number {
  if (!Number.isFinite(value) || !value) {
    return 0;
  }
  return Math.max(0, Math.min(10_000, Math.round(value)));
}

function normalizePreRollDurationMs(value: number | undefined): number {
  if (!Number.isFinite(value) || !value) {
    return 0;
  }
  return Math.max(0, Math.min(10_000, Math.round(value)));
}

function normalizeRecordingTimeoutMs(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value) || !value) {
    return fallback;
  }
  return Math.max(1, Math.min(MAX_RECORDING_TIMEOUT_MS, Math.round(value)));
}

async function materializeRecordingTimeline(options: {
  capturedFrames: Array<{ capturedAt: number; path: string }>;
  frameDir: string;
  frameIntervalMs: number;
  startedAt: number;
  stoppedAt: number;
}): Promise<string[]> {
  const firstFrame = options.capturedFrames[0];
  if (!firstFrame) {
    throw new Error("Electron window recording lost the first captured frame");
  }
  const timelineDir = join(options.frameDir, "timeline");
  const durationMs = Math.max(0, options.stoppedAt - options.startedAt);
  const frameCount = Math.max(2, Math.ceil(durationMs / options.frameIntervalMs) + 1);
  const timelinePaths: string[] = [];
  let sourceIndex = 0;

  await mkdir(timelineDir, { recursive: true });
  for (let index = 0; index < frameCount; index += 1) {
    const timestamp = options.startedAt + index * options.frameIntervalMs;
    while (
      sourceIndex + 1 < options.capturedFrames.length &&
      (options.capturedFrames[sourceIndex + 1]?.capturedAt ?? Number.POSITIVE_INFINITY) <= timestamp
    ) {
      sourceIndex += 1;
    }
    const sourcePath = options.capturedFrames[sourceIndex]?.path ?? firstFrame.path;
    const timelinePath = join(timelineDir, `frame-${String(index + 1).padStart(6, "0")}.png`);
    await copyFile(sourcePath, timelinePath);
    timelinePaths.push(timelinePath);
  }
  return timelinePaths;
}

async function waitFor(durationMs: number, signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolveWait, reject) => {
    if (signal?.aborted) {
      reject(asError(signal.reason, "Electron window recording wait aborted"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", handleAbort);
      resolveWait();
    }, durationMs);
    const handleAbort = () => {
      clearTimeout(timer);
      reject(asError(signal?.reason, "Electron window recording wait aborted"));
    };
    signal?.addEventListener("abort", handleAbort, { once: true });
  });
}

function resolveElectronRecordingOutputPath(value: string | undefined): string {
  return resolve(
    value?.trim() ||
      process.env.CODEX_E2E_VIDEO_PATH?.trim() ||
      join(process.env.SPARK_E2E_ARTIFACT_DIR?.trim() || process.cwd(), "electron-repro.webm"),
  );
}

function asError(value: unknown, fallback: string): Error {
  if (value instanceof Error) {
    return value;
  }
  return new Error(value ? String(value) : fallback);
}
