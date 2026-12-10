/**
 * Spark: the in-app update animation (the approved cut7), main-process side.
 * The animation itself is local files (resources/spark-update-fx): no network, no AI, no sign-in.
 * This module is the pure half: it turns real events (the user's click, bytes received, the sha256
 * check, his Restart click) into messages for the animation window and back. The Electron window
 * is injected, so the logic is testable without Electron.
 *
 * Rules kept from the update feature: nothing downloads before his click on "Install now"; the
 * installer folder opens only after his click on "Restart to finish"; any failure to open the
 * animation falls back to the plain dialog (the orchestrator catches the rejection).
 */

import type { PrivateUpdateUi } from "./privateUpdateStartup.js";

export type FxToWindow =
  | { type: "init"; capture?: string | undefined; current: string; latest: string; total: number }
  | { type: "progress"; done: number; total: number }
  | { type: "verified" }
  | { type: "error"; message: string };

export type FxFromWindow = { type: "ready" | "shown" | "install" | "later" | "close" | "complete" | "restart" | "imploded" };

export interface FxWindowLike {
  send: (message: FxToWindow) => void;
  onMessage: (handler: (message: FxFromWindow) => void) => void;
  onClosed: (handler: () => void) => void;
  /** Shows the window once the page is ready. */
  show: () => void;
  close: () => void;
}

export interface PrivateUpdateFxDeps {
  /** Opens the animation window (hidden until ready). Rejects if it cannot. */
  openWindow: () => Promise<FxWindowLike>;
  /** PNG data URL of the current Spark window, or undefined. */
  capture: () => Promise<string | undefined>;
  logger: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
  readyTimeoutMs?: number;
  /** After Restart is pressed, wait at most this long for the implosion to end. */
  implodeTimeoutMs?: number;
  progressIntervalMs?: number;
  now?: () => number;
}

const KNOWN: ReadonlySet<string> = new Set(["ready", "shown", "install", "later", "close", "complete", "restart", "imploded"]);

export function createPrivateUpdateFx(deps: PrivateUpdateFxDeps): PrivateUpdateUi {
  const readyTimeoutMs = deps.readyTimeoutMs ?? 8000;
  const implodeTimeoutMs = deps.implodeTimeoutMs ?? 7000;
  const progressIntervalMs = deps.progressIntervalMs ?? 100;
  const now = deps.now ?? (() => Date.now());
  let win: FxWindowLike | undefined;
  let closed = false;
  let lastProgressAt = -Infinity;
  let choiceResolve: ((c: "install" | "later") => void) | undefined;
  let restartResolve: ((restart: boolean) => void) | undefined;
  let restartPressed = false;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let restartSettled: boolean | undefined;

  const settleRestart = (value: boolean) => {
    if (restartSettled !== undefined) return;
    restartSettled = value;
    if (restartTimer) clearTimeout(restartTimer);
    restartResolve?.(value);
  };
  const safeSend = (message: FxToWindow) => {
    if (!win || closed) return;
    try {
      win.send(message);
    } catch (error) {
      deps.logger.warn("[private-update-fx] send failed:", error instanceof Error ? error.message : String(error));
    }
  };
  const closeWindow = () => {
    if (closed) return;
    closed = true;
    try {
      win?.close();
    } catch {
      // already gone
    }
    choiceResolve?.("later");
    settleRestart(restartPressed);
  };

  return {
    async show(info) {
      const opened = await deps.openWindow();
      win = opened;
      let readyResolve!: () => void;
      const ready = new Promise<void>((resolve) => {
        readyResolve = resolve;
      });
      opened.onMessage((message) => {
        if (!message || !KNOWN.has(message.type)) return;
        switch (message.type) {
          case "ready":
            readyResolve();
            break;
          case "install":
            choiceResolve?.("install");
            break;
          case "later":
            if (choiceResolve) choiceResolve("later");
            else closeWindow();
            break;
          case "close":
            closeWindow();
            break;
          case "restart":
            restartPressed = true;
            restartTimer = setTimeout(() => settleRestart(true), implodeTimeoutMs);
            break;
          case "imploded":
            restartPressed = true;
            settleRestart(true);
            break;
          default:
            break;
        }
      });
      opened.onClosed(() => {
        closed = true;
        choiceResolve?.("later");
        settleRestart(restartPressed);
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("animation window did not become ready")), readyTimeoutMs);
      });
      try {
        await Promise.race([ready, timeout]);
      } catch (error) {
        closeWindow();
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
      const capture = await deps.capture().catch(() => undefined);
      const choice = new Promise<"install" | "later">((resolve) => {
        choiceResolve = resolve;
      });
      safeSend({ type: "init", capture, current: info.currentId, latest: info.latestId, total: info.totalBytes });
      opened.show();
      return choice;
    },
    progress(received, total) {
      const t = now();
      if (received < total && t - lastProgressAt < progressIntervalMs) return;
      lastProgressAt = t;
      safeSend({ type: "progress", done: received, total });
    },
    verified() {
      safeSend({ type: "verified" });
    },
    error(message) {
      safeSend({ type: "error", message });
    },
    awaitRestart() {
      return new Promise<boolean>((resolve) => {
        if (restartSettled !== undefined) {
          resolve(restartSettled);
          return;
        }
        restartResolve = resolve;
        if (closed) settleRestart(restartPressed);
      });
    },
    close() {
      closeWindow();
    },
  };
}
