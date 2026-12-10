/**
 * Spark welcome, v178: "app first, clip second". The clip itself (welcome.html, welcome.js, art.png and the two sounds) is not touched.
 *
 * Why v171 to v177 kept failing (evidence: the v171 and v173 logs): the real app needs about 15 to 17 s after launch to show its home page
 * (its background host process needs about 9 s just to boot, then the home data arrives 3 to 6 s later). The clip is 7.2 s. Every earlier
 * version started the clip at once and then had to cover the 8 to 10 s gap: with a still picture (looks stale and frozen), with an
 * unfinished window (blank for seconds), or with a window moved and painted under the moving clip (jolts).
 *
 * v178 does not cover a gap any more. The order is:
 *  1. The real window loads HIDDEN. The desktop stays the live desktop (nothing is grabbed, nothing is on screen).
 *  2. When the app is really ready (home content on the page, host calls finished, page quiet) the screen is grabbed once (the real window
 *     is still hidden, so it is not in the picture).
 *  3. The picture goes into the invisible overlay as a plain image (the screen looks unchanged), then the real, ready window is shown in
 *     its own place UNDER the picture, and a real picture of it is taken for the clip's last frames.
 *  4. Only now the clip starts. The app is already finished, so the clip's own end fade (5.0 to 7.2 s) shows the true live window.
 *     Nothing moves, paints or loads under the clip. Nothing is held still at the end.
 *  5. A key or click is a skip. Deadlines: overlay closed 9 s after its first frames; if the app is not ready within the wait limit the
 *     real window is simply shown and no clip plays; every failure shows the real window.
 * Everything is injected, so it can be tested without Electron.
 */

export interface FlowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FlowMessage {
  type: string;
  [key: string]: unknown;
}

export interface FlowPicture {
  dataUrl: string;
  dispW: number;
  dispH: number;
}

export interface FlowOverlay {
  /** Creates the (invisible, off-screen) overlay window and loads the clip page. */
  load(): Promise<void>;
  /** Shows the overlay off-screen so that it can draw. */
  showOffscreen(): void;
  /** Puts the picture into the overlay as a plain image, decoded and drawn twice. false = it could not be done. */
  placePicture(dataUrl: string): Promise<boolean>;
  /** Moves the overlay onto the screen. */
  putOnScreen(): void;
  send(message: FlowMessage): void;
  onMessage(handler: (message: FlowMessage) => void): void;
  onClosed(handler: () => void): void;
  /** Removes the plain image in one step (after the clip's own first frames are on screen). */
  removePicture(): Promise<void>;
  /** From now on the mouse and keys go to the windows below. */
  passThrough(): void;
  focus(): void;
  close(): void;
  /** Writes the audio state of the clip page to the log. */
  probeAudio(label: string): void;
}

export interface FlowMain {
  /** Resolves true when the real window exists (waits a short while for it). */
  ready(): Promise<boolean>;
  /** The real window's own place on screen (DIP). */
  rect(): FlowRect | undefined;
  /**
   * Resolves "settled" when the real app has shown its home content and has been quiet, "timeout" after maxMs.
   * onContent is called once when the home content first appears (a hint that the end is near).
   */
  waitSettled(maxMs: number, onContent: () => void): Promise<"settled" | "timeout">;
  /** Shows the real window in its own place without taking the focus. Safe to call again. */
  showInPlace(): void;
  /** A picture (data URL) of the real window as it is now, or undefined. */
  capture(): Promise<string | undefined>;
  focus(): void;
}

export type FlowOutcome = "off" | "failed" | "played" | "skipped" | "timeout" | "app-late";

export interface FlowDeps {
  enabled: () => Promise<boolean>;
  captureEnabled: () => Promise<boolean>;
  grab: () => Promise<FlowPicture | undefined>;
  /** Primary display size in DIP, used when there is no screen picture. */
  displaySize: () => { dispW: number; dispH: number };
  makeOverlay: () => FlowOverlay;
  main: FlowMain;
  log: (line: string) => void;
  now: () => number;
  /** Runs fn after ms; returns a function that cancels it. */
  after: (ms: number, fn: () => void) => () => void;
  timing?: Partial<FlowTiming>;
}

export interface FlowTiming {
  /** Longest wait for the real app to be ready (from the start of the welcome). Later: no clip, the window is just shown. */
  appWaitMs: number;
  /** Longest wait for the clip page to say "ready". */
  readyMs: number;
  /** Longest wait for the screen grab. */
  grabMs: number;
  /** Longest wait for the picture of the real window. */
  captureMs: number;
  /** After the real window is shown under the picture: wait before the clip starts, so its first paint is done. */
  paintMs: number;
  /** Longest wait from "init" to the clip's first drawn frames. */
  firstFrameMs: number;
  /** After the first frames: tell the clip "app ready" (after its own 0.8 s step that puts the real-window picture into its last frames). */
  appMs: number;
  /** After the first frames: mouse and keys go through. */
  passThroughMs: number;
  /** After the first frames: the overlay is closed whatever happens. */
  hardMs: number;
  /** Everything is closed and the real window shown whatever happens. */
  safetyMs: number;
}

export const FLOW_TIMING: FlowTiming = {
  appWaitMs: 30000,
  readyMs: 12000,
  grabMs: 3500,
  captureMs: 1500,
  paintMs: 700,
  firstFrameMs: 6000,
  appMs: 1500,
  passThroughMs: 4900,
  hardMs: 9000,
  safetyMs: 60000,
};

export async function runWelcomeFlow(deps: FlowDeps): Promise<FlowOutcome> {
  const T: FlowTiming = { ...FLOW_TIMING, ...(deps.timing ?? {}) };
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
  let finishNow: (outcome: FlowOutcome) => void = () => undefined;
  const outcome = new Promise<FlowOutcome>((resolve) => {
    finishNow = (o: FlowOutcome) => {
      if (finished) return;
      finished = true;
      for (const c of cancels) c();
      cancels.length = 0;
      // Whatever happened: the real window is shown in its place and focused, and the overlay is gone.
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
      resolve(o);
    };
  });
  cancels.push(deps.after(T.safetyMs, () => finishNow("timeout")));

  let readySeen = false;
  let readyResolve: () => void = () => undefined;
  const readyPromise = new Promise<void>((resolve) => {
    readyResolve = resolve;
  });
  let shownSeen = false;
  const onShown = () => {
    if (shownSeen || finished) return;
    shownSeen = true;
    framesSeen = true;
    log("clip's first frames are on screen");
    void overlay.removePicture().then(() => log("plain screen picture removed in one step"));
    overlay.focus();
    for (const ms of [1200, 2600]) cancels.push(deps.after(ms, () => overlay.probeAudio(`${ms} ms after the first frames`)));
    cancels.push(
      deps.after(T.appMs, () => {
        overlay.send({ type: "app" });
        log("clip told 'app ready' (it already is): the clip's own end fade shows the live window");
      }),
    );
    cancels.push(
      deps.after(T.passThroughMs, () => {
        overlay.passThrough();
        deps.main.focus();
        log("mouse and keys now go through to the live window");
      }),
    );
    cancels.push(deps.after(T.hardMs, () => finishNow("timeout")));
  };

  overlay.onClosed(() => finishNow(skipped ? "skipped" : "played"));
  overlay.onMessage((m) => {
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
          log("skipped by a key or click: the live window is already under the clip");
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
      // 1. The real window loads hidden. The overlay page is loaded (hidden, off-screen) once the home content starts to appear.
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
      cancels.push(deps.after(Math.round(T.appWaitMs * 0.5), loadOverlay));
      const settled = await deps.main.waitSettled(Math.max(1000, T.appWaitMs - (deps.now() - t0)), () => {
        log("home content is appearing in the hidden real window");
        loadOverlay();
      });
      if (finished) return;
      if (settled !== "settled") {
        log(`the app was not ready within ${Math.round(T.appWaitMs / 1000)} s: no clip, the real window is shown as it is`);
        finishNow("app-late");
        return;
      }
      log("the real app is ready and quiet");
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

      // 2. One screen grab, the real window still hidden.
      const grabWanted = await deps.captureEnabled().catch(() => true);
      const picture = grabWanted
        ? await new Promise<FlowPicture | undefined>((resolve) => {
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
        : undefined;
      if (finished) return;
      log(picture ? "real screen grabbed (exact picture, the real window was hidden)" : "no screen picture, the clip draws its own backdrop");

      // 3. Picture over the screen, then the ready real window under it.
      overlay.showOffscreen();
      if (picture) {
        const placed = await overlay.placePicture(picture.dataUrl);
        if (finished) return;
        log(placed ? "plain screen picture placed in the overlay and drawn" : "plain screen picture could not be placed");
      }
      overlay.putOnScreen();
      log("overlay is on screen (the screen looks unchanged)");
      const rect = deps.main.rect();
      deps.main.showInPlace();
      log("real window shown in its place under the picture");
      await new Promise<void>((resolve) => cancels.push(deps.after(T.paintMs, resolve)));
      if (finished) return;
      const app = await new Promise<string | undefined>((resolve) => {
        const cancel = deps.after(T.captureMs, () => resolve(undefined));
        deps.main
          .capture()
          .then((c) => {
            cancel();
            resolve(c);
          })
          .catch(() => {
            cancel();
            resolve(undefined);
          });
      });
      if (finished) return;
      log(app ? "picture of the real window taken for the clip's last frames" : "no picture of the real window (the clip draws a plain window shape)");

      // 4. The clip.
      const size = picture ?? deps.displaySize();
      overlay.send({
        type: "init",
        desktop: picture?.dataUrl,
        dispW: size.dispW,
        dispH: size.dispH,
        dissolve: true,
        ...(rect ? { standin: { rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height }, ...(app ? { app } : {}) } } : {}),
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
