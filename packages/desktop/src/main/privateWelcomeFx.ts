/**
 * Spark v148: the welcome animation, main-process side (pure logic, the Electron parts are injected).
 *
 * Rules:
 * - Plays on a normal launch only. It is never used for an update (that is privateUpdateFx).
 * - It never blocks or delays startup: run() is fire-and-forget for the app, every step has a time limit,
 *   and every failure ends quietly with the app already starting on its own.
 * - Desktop capture is optional. One picture of the primary display, memory only: it is handed to the window
 *   as a data URL and dropped; nothing is written, logged (only sizes and timings) or sent. If capture is off,
 *   denied, slow or empty, the same scene plays over a generated backdrop (the window builds it itself).
 */

export type WelcomeToWindow =
  | {
      type: "init";
      desktop?: string | undefined;
      dispW: number;
      dispH: number;
      /** v167: the window is transparent and fades itself out into the live app when the app is ready. */
      dissolve?: boolean | undefined;
      /** A stand-in for the app window (last session's picture, or none = dark shell) so the animation never waits for the app. */
      standin?: { app?: string | undefined; rect: { x: number; y: number; w: number; h: number } } | undefined;
    }
  | { type: "app"; app?: string | undefined; rect?: { x: number; y: number; w: number; h: number } | undefined };

export type WelcomeFromWindow = { type: "ready" | "shown" | "skip" | "done" | "failed" | "lite" | "marks"; reason?: string; avgMs?: number; list?: string; gaps?: string };

export interface WelcomeWindowLike {
  send: (message: WelcomeToWindow) => void;
  onMessage: (handler: (message: WelcomeFromWindow) => void) => void;
  onClosed: (handler: () => void) => void;
  show: () => void;
  /** v171: puts the still empty, transparent window where it will be seen, before the picture is sent. Optional. */
  prepare?: (desktopDataUrl?: string) => Promise<void>;
  /** Makes the (invisible) window visible. Called after its first frame is drawn. Optional. */
  reveal?: () => void;
  /** True when the window is transparent and does its own end dissolve (v167). */
  dissolve?: boolean;
  close: () => void;
}

export interface WelcomeFxDeps {
  /** Settings switch "Welcome animation". */
  enabled: () => Promise<boolean>;
  /** Settings switch "use my desktop picture". */
  captureEnabled: () => Promise<boolean>;
  /** One picture of the primary display, or undefined. Must not persist it anywhere. */
  prepareCapture?: () => void;
  captureDesktop: () => Promise<{ dataUrl: string; dispW: number; dispH: number } | undefined>;
  /** Where the real window will be, plus the stored picture of the app from the last session (if any). Optional. */
  getStandIn?: () => Promise<{ app?: string | undefined; rect: { x: number; y: number; w: number; h: number } } | undefined>;
  /** Primary display size in DIP, used when there is no capture. */
  displaySize: () => { dispW: number; dispH: number };
  /** Opens the full-screen window (hidden until shown). Rejects if it cannot. */
  openWindow: () => Promise<WelcomeWindowLike>;
  /** Resolves with a picture of the real Spark window once it is visible, or undefined if it never shows. */
  waitForApp: (signal: { cancelled: boolean }) => Promise<{ app?: string | undefined; rect?: { x: number; y: number; w: number; h: number } | undefined } | undefined>;
  logger: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
  captureTimeoutMs?: number;
  readyTimeoutMs?: number;
  maxTotalMs?: number;
  revealFallbackMs?: number;
  /** Called once when the animation is over, however it ended. Brings the real Spark window to the front. */
  afterEnd?: () => void;
  /** Called once when the overlay has drawn its first frame and is visible. Lets the real window show behind it. */
  onShown?: () => void;
  now?: () => number;
}

/**
 * Messages from a window can arrive before the main process has attached its handler (the page sends "ready" while
 * it is still loading, i.e. before loadFile() resolves). Without this the first message is lost and the window is
 * judged "not ready". The relay keeps early messages and hands them over, in order, to the first subscriber.
 */
export function createMessageRelay<T>(): { push: (message: T) => void; subscribe: (handler: (message: T) => void) => void } {
  const handlers: Array<(message: T) => void> = [];
  const early: T[] = [];
  return {
    push: (message) => {
      if (handlers.length === 0) {
        if (early.length < 50) early.push(message);
        return;
      }
      for (const h of handlers) h(message);
    },
    subscribe: (handler) => {
      handlers.push(handler);
      for (const m of early.splice(0)) handler(m);
    },
  };
}

export type WelcomeOutcome = "off" | "failed" | "played" | "skipped" | "timeout";

const KNOWN: ReadonlySet<string> = new Set(["ready", "shown", "skip", "done", "failed", "lite", "marks"]);

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, t]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** Never rejects. Resolves when the animation is over (or never started), so callers can wait on it safely. */
export async function runWelcomeFx(deps: WelcomeFxDeps): Promise<WelcomeOutcome> {
  const now = deps.now ?? (() => Date.now());
  const started = now();
  try {
    if (!(await deps.enabled())) {
      deps.logger.info("[welcome-fx] off in settings");
      return "off";
    }
    let desktop: { dataUrl: string; dispW: number; dispH: number } | undefined;
    let captureWanted = false;
    try {
      captureWanted = await deps.captureEnabled();
    } catch {
      captureWanted = false;
    }
    // The capture runs while the overlay window opens. The animation never waits for it longer than captureTimeoutMs
    // (counted from now); if it is late the same scene plays over the generated backdrop.
    let grabDoneAt = now();
    const takeCapture = async (): Promise<void> => {
      if (!captureWanted) return;
      const capStart = now();
      try {
        const d = await withTimeout(deps.captureDesktop(), deps.captureTimeoutMs ?? 8000, "desktop capture");
        grabDoneAt = now();
        if (!d || !d.dataUrl) {
          deps.logger.warn("[welcome-fx] capture returned nothing, using the generated backdrop");
        } else {
          desktop = d;
          deps.logger.info(`[welcome-fx] capture ok ${d.dispW}x${d.dispH} in ${now() - capStart} ms (kept in memory only)`);
        }
      } catch (error) {
        grabDoneAt = now();
        deps.logger.warn("[welcome-fx] capture not used, generated backdrop:", error instanceof Error ? error.message : String(error));
      }
    };
    if (!captureWanted) deps.logger.info("[welcome-fx] desktop capture is off in settings, generated backdrop, no screen picture taken");
    let win: WelcomeWindowLike;
    try {
      win = await deps.openWindow();
    } catch (error) {
      deps.logger.warn("[welcome-fx] window did not open:", error instanceof Error ? error.message : String(error));
      return "failed";
    }
    deps.logger.info(`[welcome-fx] overlay window loaded (hidden) after ${now() - started} ms`);
    // The REAL desktop is always used when the screen can be captured: wait for it (up to captureTimeoutMs), then play.
    await takeCapture();
    const signal = { cancelled: false };
    return await new Promise<WelcomeOutcome>((resolve) => {
      let settled = false;
      let skipped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (outcome: WelcomeOutcome) => {
        if (settled) return;
        settled = true;
        signal.cancelled = true;
        if (timer) clearTimeout(timer);
        try {
          win.close();
        } catch {
          // already gone
        }
        desktop = undefined; // drop the picture reference
        try {
          deps.afterEnd?.();
        } catch (error) {
          deps.logger.warn("[welcome-fx] afterEnd failed", error);
        }
        deps.logger.info(`[welcome-fx] end: ${outcome} after ${now() - started} ms`);
        resolve(outcome);
      };
      timer = setTimeout(() => finish("timeout"), deps.maxTotalMs ?? 62000);
      win.onClosed(() => finish(skipped ? "skipped" : "played"));
      let readySeen = false;
      let shownSeen = false;
      const markShown = (why: string) => {
        if (shownSeen || settled) return;
        shownSeen = true;
        try {
          win.reveal?.();
          deps.onShown?.();
        } catch (error) {
          deps.logger.warn("[welcome-fx] reveal failed", error);
        }
        deps.logger.info(`[welcome-fx] overlay visible (${why}), ${now() - grabDoneAt} ms after the screen grab was done`);
      };
      const readyTimer = setTimeout(() => {
        if (!readySeen) {
          deps.logger.warn("[welcome-fx] window not ready in time");
          finish("failed");
        }
      }, deps.readyTimeoutMs ?? 8000);
      win.onMessage((message) => {
        if (!message || !KNOWN.has(message.type)) return;
        switch (message.type) {
          case "ready": {
            if (readySeen) break; // the page may repeat "ready" until it gets "init"
            readySeen = true;
            clearTimeout(readyTimer);
            void (async () => {
              if (settled) return;
              win.show();
              try {
                await win.prepare?.(desktop?.dataUrl);
              } catch (error) {
                deps.logger.warn("[welcome-fx] prepare failed", error);
              }
              let standin: Awaited<ReturnType<NonNullable<WelcomeFxDeps["getStandIn"]>>>;
              try {
                standin = await deps.getStandIn?.();
              } catch {
                standin = undefined;
              }
              if (settled) return;
              const size = desktop ?? deps.displaySize();
              win.send({ type: "init", desktop: desktop?.dataUrl, dispW: size.dispW, dispH: size.dispH, standin, dissolve: win.dissolve === true });
              desktop = undefined;
              deps.logger.info(`[welcome-fx] animation started after ${now() - started} ms`);
              // If the page never draws its first frame, close the overlay and show the normal app (never reveal a blank overlay).
              setTimeout(() => {
                if (!shownSeen && !settled) {
                  deps.logger.warn("[welcome-fx] first frame never drawn, closing the overlay");
                  finish("failed");
                }
              }, deps.revealFallbackMs ?? 6000);
                void deps
                  .waitForApp(signal)
                  .then((app) => {
                    if (settled) return;
                    win.send({ type: "app", app: app?.app, rect: app?.rect });
                  })
                  .catch((error: unknown) => {
                    deps.logger.warn("[welcome-fx] app capture failed:", error instanceof Error ? error.message : String(error));
                    if (!settled) win.send({ type: "app" });
                  });
            })();
            break;
          }
          case "shown":
            markShown("first frame drawn");
            break;
          case "skip":
            skipped = true;
            break;
          case "done":
            finish(skipped ? "skipped" : "played");
            break;
          case "failed":
            deps.logger.warn("[welcome-fx] window reported a failure:", message.reason ?? "unknown");
            finish("failed");
            break;
          case "marks":
            deps.logger.info(`[welcome-fx] page marks (ms on the page clock): ${String(message.list ?? "").slice(0, 300)}; first 40 frame gaps (ms): ${String(message.gaps ?? "").slice(0, 300)}`);
            break;
          case "lite":
            deps.logger.info(`[welcome-fx] slow GPU, lighter mode (avg frame ${message.avgMs ?? "?"} ms)`);
            break;
          default:
            break;
        }
      });
    });
  } catch (error) {
    deps.logger.warn("[welcome-fx] unexpected error, ignoring:", error instanceof Error ? error.message : String(error));
    return "failed";
  }
}
