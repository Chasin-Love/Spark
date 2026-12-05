/**
 * The sample source of the main window's renderer heap (registry row four).
 *
 * The renderer reads `performance.memory` every 60 seconds and, in the same reading that writes the local diagnostic log, sends it
 * one-way to main over the preload bridge; here the latest reading is stored, and the next 10-second tick merges it into the
 * `renderer_main` role's complete sample, becoming `heap_used_kb_mean` / `heap_used_kb_peak`.
 *
 * Heap only: the sole source of the renderer's CPU and RSS is main's `getAppMetrics()`,
 * and mixing a 60-second-basis reading into the 10-second series would pollute `sample_count` and the statistics.
 * Each reading contributes only one heap sample (cleared on delivery); an old value is never passed off as a current fact.
 *
 * Attribution trusts only the sending webContents: the main window's webContents is `renderer_main`,
 * and samples from the resource manager / about / DevTools / `<webview>` guests are all dropped (they belong to
 * `chromium_other` and `renderer_guest`, which carry no heap per the role definition table).
 */

import { ipcMain } from "electron";
import { PlatformChannels, rendererHeapSampleSchema } from "@spark/shared";
import type { ProcessResourceSampleSource } from "./processResourceSampleSources.js";
import { isMainApplicationWindowWebContents } from "./resourceManagerWindow.js";

/** Sending webContents id -> heap reading (KB) not yet delivered. */
const pendingHeapUsedKb = new Map<number, number>();

/**
 * The main-side trust boundary: the payload comes from a renderer and is validated against a `strict` schema;
 * invalid messages (missing fields, wrong types, smuggled extra fields like paths) are dropped outright, never thrown.
 */
export function ingestRendererHeapSample(webContentsId: number, raw: unknown): void {
  if (!isMainApplicationWindowWebContents(webContentsId)) {
    return;
  }
  const parsed = rendererHeapSampleSchema.safeParse(raw);
  if (!parsed.success) {
    return;
  }
  pendingHeapUsedKb.set(webContentsId, parsed.data.heapUsedKb);
}

/** The preload bridge's main-side landing point: listens only for one-way send, provides no invoke. */
export function registerRendererHeapSampleIpc(): void {
  // This channel allows only one listener: repeat registration does not stack, avoiding the same sample being ingested multiple times.
  ipcMain.removeAllListeners(PlatformChannels.ReportRendererHeapSample);
  ipcMain.on(PlatformChannels.ReportRendererHeapSample, (event, payload: unknown) => {
    ingestRendererHeapSample(event.sender.id, payload);
  });
}

export const rendererHeapProcessResourceSampleSource: ProcessResourceSampleSource = {
  id: "renderer_heap",
  sample(context) {
    // Take before delivering: a throwing delivery still leaves no old reading behind for the next tick.
    const arrivedHeapUsedKb = [...pendingHeapUsedKb.values()];
    pendingHeapUsedKb.clear();
    if (arrivedHeapUsedKb.length === 0) {
      return;
    }
    /**
     * With multiple windows, take the maximum of this tick's arrived readings. This is not rss's "max across all processes in the same tick":
     * each window's 60-second timer has its own phase, and one 10-second tick usually receives only some windows' readings,
     * so `heap_used_kb_peak` is the largest single window and `heap_used_kb_mean` is the blended average of window readings.
     * Heap is only an added 60-second-basis dimension; no old readings are kept for it (the other side of clear-on-delivery).
     */
    context.addRoleHeapSample("renderer_main", Math.max(...arrivedHeapUsedKb));
  },
  reset() {
    pendingHeapUsedKb.clear();
  },
};
