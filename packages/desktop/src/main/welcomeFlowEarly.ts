/**
 * Spark welcome, v179: "the clip is the loading screen". The clip files are not touched and welcomeFlow.ts (v178, the locked base) is not touched.
 *
 * v178 waits until the real app is finished (about 17 s) and only then starts the clip. v179 starts the clip as soon as the real app's
 * home content first appears in the hidden window (about 12 s, 5 s earlier), so the app finishes loading BEHIND the clip:
 *  1. The real window loads hidden. The desktop stays live.
 *  2. When the home content first appears: one screen grab (real window still hidden), the picture goes into the overlay, the clip starts.
 *  3. The real window stays hidden until the app is settled AND the clip is at about 3.8 s (its own end fade starts at 5.0 s). Then it is
 *     shown in place under the clip (the clip's frames are opaque, nothing shows through), painted for 0.5 s, and the clip is told
 *     "app ready". The clip's own end fade (5.0 to 7.2 s) then shows the finished live window, exactly like v178.
 *  4. The clip's last frames contain a picture of the real window: the one saved after the last run (stand-in), or, on a first run, a plain
 *     dark window shape. After the clip the real window is captured and saved for the next start.
 *  5. If the app settles late (after the clip's 7.2 s) the clip holds its last frame until it does, then fades (limit 30 s after the first frames).
 * Everything is injected, so it can be tested without Electron.
 */
import type { FlowDeps, FlowMain, FlowMessage, FlowOutcome, FlowPicture } from "./welcomeFlow.js";

export interface EarlyMain extends FlowMain {
  /** The picture of the finished window saved after the last run (data URL), or undefined. */
  loadStandin(): Promise<string | undefined>;
  /** Captures the live, finished window and saves it for the next start. */
  saveStandin(): Promise<void>;
}

export interface EarlyDeps extends Omit<FlowDeps, "main" | "timing"> {
  main: EarlyMain;
  timing?: Partial<EarlyTiming>;
  /** v182: the clip plays this many times slower (sent with init). */
  stretch?: () => number;
  /** v183: seconds of build-up the clip plays before the approved clip (sent with init). */
  prefix?: () => number;
}

export interface EarlyTiming {
  /** Longest wait for the home content to appear (from the start). Later: no clip, the window is shown as it is. */
  contentWaitMs: number;
  /** The overlay page starts loading (hidden) this long after the start, so that it is ready when the content appears. */
  overlayLoadMs: number;
  readyMs: number;
  grabMs: number;
  /** Longest wait for the clip's first frames after "init". */
  firstFrameMs: number;
  /** Real window shown in place under the clip this long after the clip's first frames, at the earliest. */
  showAtMs: number;
  /** After the real window is shown: paint time before the clip is told "app ready". */
  paintMs: number;
  passThroughMs: number;
  /** After the first frames: the overlay is closed whatever happens. */
  hardMs: number;
  safetyMs: number;
  /** After the end: wait before the finished window is captured and saved for the next start. */
  saveMs: number;
}

export const EARLY_TIMING: EarlyTiming = {
  contentWaitMs: 40000,
  overlayLoadMs: 6000,
  readyMs: 12000,
  grabMs: 3500,
  firstFrameMs: 6000,
  showAtMs: 3800,
  paintMs: 500,
  passThroughMs: 4900,
  hardMs: 30000,
  safetyMs: 80000,
  saveMs: 1500,
};

export async function runWelcomeFlowEarly(deps: EarlyDeps): Promise<FlowOutcome> {
  const T: EarlyTiming = { ...EARLY_TIMING, ...(deps.timing ?? {}) };
  const t0 = deps.now();
  const log = (line: string) => deps.log(`${line} (${deps.now() - t0} ms after the welcome began)`);

  let enabled = true;
  try {
    enabled = await deps.enabled();
  } catch {
    enabled = true;
  }
  if (!enabled) {
    log("welcome is off in settings, the real window is shown");
    deps.main.showInPlace();
    return "off";
  }

  const overlay = deps.makeOverlay();
  const cancels: Array<() => void> = [];
  let finished = false;
  let skipped = false;
  let framesSeen = false;
  let framesAt = 0;
  let appSettled = false;
  let windowShown = false;
  let appTold = false;
  let finishNow: (outcome: FlowOutcome) => void = () => undefined;
  const outcome = new Promise<FlowOutcome>((resolve) => {
    finishNow = (o: FlowOutcome) => {
      if (finished) return;
      finished = true;
      for (const c of cancels) c();
      cancels.length = 0;
      try {
        deps.main.showInPlace();
      } catch (error) {
        deps.log(`[welcome-fx] could not show the real window: ${String(error)}`);
      }
      try {
        overlay.passThrough();
      } catch {
        // gone
      }
      try {
        overlay.close();
      } catch {
        // gone
      }
      try {
        deps.main.focus();
      } catch {
        // gone
      }
      log(`welcome ended: ${o}`);
      if (appSettled && (o === "played" || o === "skipped")) {
        deps.after(T.saveMs, () => {
          void deps.main
            .saveStandin()
            .then(() => log("picture of the finished window saved for the next start"))
            .catch(() => undefined);
        });
      }
      resolve(o);
    };
  });
  cancels.push(deps.after(T.safetyMs, () => finishNow("timeout")));

  let readySeen = false;
  let readyResolve: () => void = () => undefined;
  const readyPromise = new Promise<void>((resolve) => {
    readyResolve = resolve;
  });

  const showWindowUnderClip = () => {
    if (windowShown || finished) return;
    windowShown = true;
    deps.main.showInPlace();
    log("real window shown in its place under the clip (the clip's frames are opaque)");
  };
  const tellApp = () => {
    if (appTold || finished) return;
    appTold = true;
    overlay.send({ type: "app" });
    log("clip told 'app ready': its own end fade shows the live window");
    cancels.push(
      deps.after(Math.max(0, framesAt + T.passThroughMs - deps.now()), () => {
        overlay.passThrough();
        deps.main.focus();
        log("mouse and keys now go through to the live window");
      }),
    );
  };
  // Called when the app is settled AND the clip is running: show the window at clip second 3.8 at the earliest, then tell the clip.
  const whenSettledAndClipRunning = () => {
    if (finished || !framesSeen || !appSettled) return;
    const wait = Math.max(0, framesAt + T.showAtMs - deps.now());
    cancels.push(
      deps.after(wait, () => {
        showWindowUnderClip();
        cancels.push(deps.after(T.paintMs, tellApp));
      }),
    );
  };

  const onShown = () => {
    if (framesSeen || finished) return;
    framesSeen = true;
    framesAt = deps.now();
    log("clip's first frames are on screen");
    void overlay.removePicture().then(() => log("plain screen picture removed in one step"));
    overlay.focus();
    for (const ms of [1200, 2600]) cancels.push(deps.after(ms, () => overlay.probeAudio(`${ms} ms after the first frames`)));
    cancels.push(deps.after(T.hardMs, () => finishNow("timeout")));
    whenSettledAndClipRunning();
  };

  overlay.onClosed(() => finishNow(skipped ? "skipped" : "played"));
  overlay.onMessage((m: FlowMessage) => {
    if (finished || !m || typeof m.type !== "string") return;
    switch (m.type) {
      case "ready":
        if (!readySeen) {
          readySeen = true;
          readyResolve();
        }
        break;
      case "shown":
        onShown();
        break;
      case "skip":
        if (!skipped) {
          skipped = true;
          log("skipped by a key or click: the real window is shown at once");
          deps.main.showInPlace();
          overlay.passThrough();
          deps.main.focus();
        }
        break;
      case "done":
        finishNow(skipped ? "skipped" : "played");
        break;
      case "failed":
        log(`clip page reported a failure: ${String(m.reason ?? "unknown")}`);
        finishNow("failed");
        break;
      case "marks":
        deps.log(`[welcome-fx] page marks (ms on the page clock): ${String(m.list ?? "").slice(0, 300)}; first 40 frame gaps (ms): ${String(m.gaps ?? "").slice(0, 300)}`);
        break;
      default:
        break;
    }
  });

  void (async () => {
    try {
      const mainExists = await deps.main.ready();
      if (finished) return;
      log(mainExists ? "real window exists and loads hidden, the desktop stays live" : "no real window found");
      let overlayLoaded: Promise<void> | undefined;
      const loadOverlay = () => {
        if (!overlayLoaded) {
          overlayLoaded = overlay.load().then(() => log("clip page loaded in the hidden overlay"));
          overlayLoaded.catch(() => undefined);
        }
      };
      cancels.push(deps.after(T.overlayLoadMs, loadOverlay));
      let contentResolve: () => void = () => undefined;
      const contentPromise = new Promise<void>((resolve) => {
        contentResolve = resolve;
      });
      const settledPromise = deps.main.waitSettled(T.contentWaitMs, () => {
        log("home content is appearing in the hidden real window: the clip starts now");
        contentResolve();
      });
      void settledPromise.then((res) => {
        if (finished) return;
        if (res === "settled") {
          appSettled = true;
          log("the real app is settled (it finished loading behind the clip or before it)");
        } else {
          log("the real app did not settle in time, it is shown as it is");
          appSettled = false;
        }
        if (!framesSeen && res !== "settled") {
          finishNow("app-late");
          return;
        }
        if (res !== "settled") {
          // clip running, app never settled: show it anyway and let the clip fade into it
          appSettled = true;
        }
        whenSettledAndClipRunning();
      });
      const timeoutLate = new Promise<"late">((resolve) => cancels.push(deps.after(T.contentWaitMs, () => resolve("late"))));
      const first = await Promise.race([contentPromise.then(() => "content" as const), timeoutLate]);
      if (finished) return;
      if (first === "late") {
        log("no home content in time: no clip, the real window is shown as it is");
        finishNow("app-late");
        return;
      }
      loadOverlay();
      await overlayLoaded;
      if (finished) return;
      const readyTimeout = new Promise<void>((resolve) => cancels.push(deps.after(T.readyMs, resolve)));
      await Promise.race([readyPromise, readyTimeout]);
      if (finished) return;
      if (!readySeen) {
        log("clip page never said ready");
        finishNow("failed");
        return;
      }

      const grabWanted = await deps.captureEnabled().catch(() => true);
      const [picture, standin] = await Promise.all([
        grabWanted
          ? new Promise<FlowPicture | undefined>((resolve) => {
              const cancel = deps.after(T.grabMs, () => {
                log("screen grab took too long, the clip uses its own backdrop");
                resolve(undefined);
              });
              deps
                .grab()
                .then((p) => {
                  cancel();
                  resolve(p);
                })
                .catch(() => {
                  cancel();
                  resolve(undefined);
                });
            })
          : Promise.resolve(undefined),
        deps.main.loadStandin().catch(() => undefined),
      ]);
      if (finished) return;
      log(picture ? "real screen grabbed (exact picture, the real window is hidden)" : "no screen picture, the clip draws its own backdrop");
      log(standin ? "picture of the finished window from the last run is used for the clip's last frames" : "no saved window picture (first run): the clip draws a plain window shape");

      overlay.showOffscreen();
      if (picture) {
        const placed = await overlay.placePicture(picture.dataUrl);
        if (finished) return;
        log(placed ? "plain screen picture placed in the overlay and drawn" : "plain screen picture could not be placed");
      }
      overlay.putOnScreen();
      log("overlay is on screen (the screen looks unchanged)");
      const rect = deps.main.rect();
      const size = picture ?? deps.displaySize();
      overlay.send({
        type: "init",
        desktop: picture?.dataUrl,
        dispW: size.dispW,
        dispH: size.dispH,
        dissolve: true,
        ...(deps.stretch ? { stretch: deps.stretch() } : {}),
        ...(deps.prefix ? { prefix: deps.prefix() } : {}),
        ...(rect ? { standin: { rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height }, ...(standin ? { app: standin } : {}) } } : {}),
      });
      log("clip started (its sound starts with its first picture)");
      cancels.push(
        deps.after(T.firstFrameMs, () => {
          if (!framesSeen) {
            log("the clip never drew its first frames");
            finishNow("failed");
          }
        }),
      );
    } catch (error) {
      log(`welcome failed: ${error instanceof Error ? error.message : String(error)}`);
      finishNow("failed");
    }
  })();

  return outcome;
}
