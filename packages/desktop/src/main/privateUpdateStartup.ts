/**
 * v142 (Spark): startup wiring for the private update check, testable orchestrator half.
 * The Electron glue in index.ts stays thin: build defines, the dialog, shell.openPath, and
 * the real fetch; every decision lives here.
 *
 * Rules (the owner's, 6:18 PM Dec 6 2026):
 * - at most one check per 24 hours, on app start; the timestamp is written before the request
 *   so a crash loop cannot hammer the server;
 * - the Settings switch turns it off (default on);
 * - the dialog is "Download now / Install later"; nothing is downloaded without his click;
 * - warn, never block: any failure logs and the app start is never delayed or broken;
 * - the token never appears in a result, a log line, or the dialog.
 */

import { join } from "node:path";

import {
  checkPrivateRelease,
  shouldRunPrivateUpdateCheck,
  type PrivateUpdateFetchLike,
} from "./privateUpdateCheck.js";
import {
  downloadPrivateInstaller,
  type PrivateUpdateFetchBytesLike,
} from "./privateUpdateDownload.js";

export interface PrivateUpdateStartupSettings {
  privateUpdateCheckEnabled?: boolean;
  privateUpdateLastCheckMs?: number;
}

/**
 * The in-app update animation (Spark cut7), as the orchestrator sees it. Optional: when it is
 * missing or fails to open, the plain dialog path below runs exactly as before.
 */
export interface PrivateUpdateUi {
  /** Opens the animation with the update card. Rejects if the window cannot open. */
  show: (info: { currentId: string; latestId: string; totalBytes: number }) => Promise<"install" | "later">;
  progress: (receivedBytes: number, totalBytes: number) => void;
  /** The download passed the sha256 check. */
  verified: () => void;
  error: (message: string) => void;
  /** Resolves after the animation shows "complete": true = he pressed Restart, false = Later/closed. */
  awaitRestart: () => Promise<boolean>;
  /** Closes the animation window. */
  close: () => void;
}

export interface PrivateUpdateStartupDeps {
  ui?: PrivateUpdateUi | undefined;
  fetchImpl: PrivateUpdateFetchLike & PrivateUpdateFetchBytesLike;
  repo: string;
  token: string;
  currentId: string;
  getSettings: () => Promise<PrivateUpdateStartupSettings>;
  setLastCheckMs: (ms: number) => Promise<void>;
  /** His choice in the dialog. */
  ask: (info: { currentId: string; latestId: string }) => Promise<"download" | "later">;
  downloadDir: string;
  /** Open the downloaded file's folder so he can run it himself. */
  openPath: (path: string) => void;
  showError: (message: string) => void;
  nowMs: number;
  logger: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
}

export type PrivateUpdateStartupOutcome =
  | "skipped"
  | "up-to-date"
  | "check-error"
  | "later"
  | "downloaded"
  | "download-error";

export async function runPrivateUpdateStartup(
  deps: PrivateUpdateStartupDeps,
): Promise<PrivateUpdateStartupOutcome> {
  try {
    const settings = await deps.getSettings();
    const run = shouldRunPrivateUpdateCheck({
      enabled: settings.privateUpdateCheckEnabled !== false,
      lastCheckMs: settings.privateUpdateLastCheckMs,
      nowMs: deps.nowMs,
      hasToken: deps.token !== "",
    });
    if (!run) {
      deps.logger.info(
        `[private-update] check not due or off (enabled=${settings.privateUpdateCheckEnabled !== false}, hasToken=${deps.token !== ""}, lastCheckMs=${settings.privateUpdateLastCheckMs ?? "none"})`,
      );
      return "skipped";
    }
    // Written before the request: a failed check still counts as the one check of the day.
    await deps.setLastCheckMs(deps.nowMs);
    const result = await checkPrivateRelease({
      fetchImpl: deps.fetchImpl,
      repo: deps.repo,
      token: deps.token,
      currentId: deps.currentId,
    });
    if (result.kind === "up-to-date") {
      deps.logger.info("[private-update] up to date at", result.latestId);
      return "up-to-date";
    }
    if (result.kind === "error") {
      deps.logger.warn("[private-update] check failed:", result.reason);
      return "check-error";
    }
    deps.logger.info("[private-update] newer delivery available:", result.latestId);
    let ui = deps.ui;
    let choice: "download" | "later";
    deps.logger.info(`[private-update] showing the update card (animation=${Boolean(ui)})`);
    if (ui) {
      try {
        const picked = await ui.show({
          currentId: deps.currentId,
          latestId: result.latestId,
          totalBytes: result.installer?.size ?? 0,
        });
        choice = picked === "install" ? "download" : "later";
      } catch (error) {
        // The animation could not open: fall back to the plain dialog, never block.
        deps.logger.warn("[private-update] animation unavailable, using dialog:", error instanceof Error ? error.message : String(error));
        ui = undefined;
        choice = await deps.ask({ currentId: deps.currentId, latestId: result.latestId });
      }
    } else {
      choice = await deps.ask({ currentId: deps.currentId, latestId: result.latestId });
    }
    deps.logger.info(`[private-update] card answered: ${choice}`);
    if (choice !== "download") {
      ui?.close();
      return "later";
    }
    if (!result.installer) {
      if (ui) ui.error("The release has no installer to download.");
      else deps.showError("The release has no installer to download.");
      return "download-error";
    }
    const download = await downloadPrivateInstaller({
      fetchImpl: deps.fetchImpl,
      token: deps.token,
      installer: result.installer,
      checksum: result.checksum,
      targetPath: join(deps.downloadDir, result.installer.name),
      onProgress: ui ? (received, total) => ui.progress(received, total) : undefined,
    });
    if (download.kind === "error") {
      if (ui) ui.error(`The update download failed: ${download.reason}`);
      else deps.showError(`The update download failed: ${download.reason}`);
      deps.logger.warn("[private-update] download failed:", download.reason);
      return "download-error";
    }
    deps.logger.info("[private-update] downloaded", download.filePath);
    if (ui) {
      ui.verified();
      // The file is saved and checked. The installer folder opens only when he presses Restart in the animation.
      deps.logger.info("[private-update] hash OK, waiting for Restart in the animation");
      const restart = await ui.awaitRestart();
      deps.logger.info(`[private-update] Restart pressed=${restart}`);
      if (restart) deps.openPath(download.filePath);
      return "downloaded";
    }
    deps.openPath(download.filePath);
    return "downloaded";
  } catch (error) {
    // Warn, never block: a settings or dialog failure must not break app start.
    deps.logger.warn("[private-update] startup check skipped:", error instanceof Error ? error.message : String(error));
    return "skipped";
  }
}
