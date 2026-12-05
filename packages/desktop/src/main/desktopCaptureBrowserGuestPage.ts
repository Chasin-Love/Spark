import type {
  CaptureBrowserGuestPageClip,
  CaptureBrowserGuestPageRequest,
  CaptureBrowserGuestPageResult,
} from "@spark/shared";
import { PlatformChannels } from "@spark/shared";
import { ipcMain, webContents } from "electron";

/**
 * Screenshot requests of the same guest serialize, as a mutual backstop with the renderer-side "exporting" mutex. `late` means this one already timed out and returned
 * while the underlying capturePage has not settled (still in flight).
 */
const inFlightCaptures = new Map<number, { late: boolean }>();

/** A hidden/occluded window may never produce frames; the bounded wait lets the renderer-side export mutex unlock. */
const CAPTURE_DEADLINE_MS = 15_000;

/**
 * From initiation, a late frame fetch may occupy this guest for at most this long. After the timeout, if the underlying capturePage is still running, no new fetch is stacked,
 * but it may never settle (window kept hidden/occluded), so it is force-released at the deadline, or this guest could never screenshot again.
 */
const LATE_CAPTURE_RELEASE_MS = 2 * CAPTURE_DEADLINE_MS;

/**
 * Convert a clip region in guest CSS px into actual frame pixels. The ratio is "frame width / CSS viewport width", not the host DPR:
 * under free-size (DPR fixed at 1 but a Retina native surface is 2x), Desktop zoom compensation, and Windows 125% / 150%
 * fractional DPR, the frame-to-CSS ratio may all differ from the screen DPR; only the measured ratio is consistent in every case.
 * Boundaries round outward, avoiding a missing pixel edge on fractional DPR; parts beyond the viewport are clipped, and null is returned when fully invisible.
 */
export function resolveGuestCaptureCropRect(
  clip: CaptureBrowserGuestPageClip,
  image: { width: number; height: number },
): { x: number; y: number; width: number; height: number } | null {
  const values = [clip.x, clip.y, clip.width, clip.height, clip.viewportWidth, clip.viewportHeight];
  if (!values.every(Number.isFinite) || clip.viewportWidth <= 0 || clip.viewportHeight <= 0) {
    return null;
  }
  const scaleX = image.width / clip.viewportWidth;
  const scaleY = image.height / clip.viewportHeight;
  const left = Math.max(0, Math.floor(clip.x * scaleX));
  const top = Math.max(0, Math.floor(clip.y * scaleY));
  const right = Math.min(image.width, Math.ceil((clip.x + clip.width) * scaleX));
  const bottom = Math.min(image.height, Math.ceil((clip.y + clip.height) * scaleY));
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * The built-in browser's "Export as PNG" and "pick-element screenshot" capture frames in main.
 * Calling `<webview>.capturePage()` directly on the renderer side crashes the renderer natively (V8 FATAL, the same pit the Agent screenshot
 * avoids), so human-user export, like the Agent screenshot, must capture frames from the guest webContents in main.
 * Only the window embedding that guest (hostWebContents === sender) may initiate, preventing any renderer from capturing another window.
 */
export function registerDesktopCaptureBrowserGuestPageIpcHandler(logger: {
  warn: (...args: unknown[]) => void;
}) {
  ipcMain.handle(
    PlatformChannels.CaptureBrowserGuestPage,
    async (
      event,
      payload: CaptureBrowserGuestPageRequest,
    ): Promise<CaptureBrowserGuestPageResult> => {
      const guestId = payload?.webContentsId;
      if (typeof guestId !== "number" || !Number.isInteger(guestId) || guestId <= 0) {
        return { success: false, error: "guest_not_found" };
      }
      const guest = webContents.fromId(guestId);
      if (!guest || guest.isDestroyed()) {
        return { success: false, error: "guest_not_found" };
      }
      if (guest.hostWebContents?.id !== event.sender.id) {
        return { success: false, error: "guest_not_owned" };
      }
      const busy = inFlightCaptures.get(guestId);
      if (busy) {
        if (busy.late) {
          logger.warn(
            `[capture-browser-guest-page] Rejecting a new capture: the last one timed out and the underlying frame grab has not settled guest=${guestId}`,
          );
        }
        return { success: false, error: "capture_in_progress" };
      }
      const entry = { late: false };
      inFlightCaptures.set(guestId, entry);
      let deadline: ReturnType<typeof setTimeout> | undefined;
      let lateRelease: ReturnType<typeof setTimeout> | undefined;
      // A timeout ends only this wait; until the underlying frame capture settles (including the late one past the timeout), the same guest keeps replying capture_in_progress,
      // without stacking a new capturePage. Release comes from one of three sources, first to arrive wins: underlying settle (including a sync throw), guest destroyed,
      // or forced release when lateness exceeds the cap.
      const release = () => {
        if (lateRelease) clearTimeout(lateRelease);
        guest.removeListener("destroyed", release);
        if (inFlightCaptures.get(guestId) === entry) inFlightCaptures.delete(guestId);
      };
      guest.once("destroyed", release);
      const capture = (async () => guest.capturePage())();
      void capture.then(release, release);
      try {
        const image = await Promise.race([
          capture,
          new Promise<never>((_, reject) => {
            deadline = setTimeout(() => reject(new Error("capture_timeout")), CAPTURE_DEADLINE_MS);
          }),
        ]);
        let frame = image;
        if (payload.clip) {
          // Capture the full frame first, then crop: the same already-verified capture path as PNG export - no extra CDP, and no entering the Agent screenshot critical section.
          const crop = resolveGuestCaptureCropRect(payload.clip, image.getSize());
          if (!crop) return { success: false, error: "clip_out_of_view" };
          frame = image.crop(crop);
        }
        const png = frame.toPNG();
        if (png.byteLength === 0) {
          return { success: false, error: "capture_failed" };
        }
        // The Buffer may be a pooled view, so slice out an independent ArrayBuffer before structured clone
        return { success: true, data: Uint8Array.from(png).buffer };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(`[capture-browser-guest-page] Capture failed guest=${guestId} error=${message}`);
        if (message === "capture_timeout" && inFlightCaptures.get(guestId) === entry) {
          entry.late = true;
          lateRelease = setTimeout(() => {
            if (inFlightCaptures.get(guestId) !== entry) return;
            logger.warn(
              `[capture-browser-guest-page] A late frame grab did not settle after ${LATE_CAPTURE_RELEASE_MS}ms, force releasing guest=${guestId}`,
            );
            release();
          }, LATE_CAPTURE_RELEASE_MS - CAPTURE_DEADLINE_MS);
        }
        return {
          success: false,
          error: message === "capture_timeout" ? "capture_timeout" : "capture_failed",
        };
      } finally {
        if (deadline) clearTimeout(deadline);
      }
    },
  );
}
