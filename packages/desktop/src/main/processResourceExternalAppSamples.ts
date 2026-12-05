/**
 * The external-sample entry for the device-level app total.
 *
 * `perf_system_window`'s app total is defined as "the Chromium family's exact total every 10 seconds,
 * plus the latest known external sample". External processes (CLI 60-second self-sampling, MCP 5-minute sampling) are not in
 * `app.getAppMetrics()` and cannot possibly give readings on main's 10-second beat, so here only each source's latest sample
 * is kept, with expiry judged by that source's own sampling period:
 * no new sample for over two periods means the process has exited or the sampling chain broke - rather undercount than pass an old value off as current fact.
 *
 * The CLI role and the MCP role call `recordExternalAppResourceSample` at their respective ingest points.
 * Pure memory, bounded, dropped on failure: no queuing, no persistence, no retries.
 */

import type { ProcessResourceRuntimeSurface } from "@spark/shared";
import {
  addAppResourceTotals,
  createEmptyAppResourceTotals,
  type AppResourceTotals,
} from "./processResourceAppTotals.js";

/** The default period when a source does not self-report one (the CLI self-sampling beat). */
export const EXTERNAL_APP_RESOURCE_SAMPLE_DEFAULT_INTERVAL_MS = 60_000;

/**
 * The source-entry cap (bounded memory).
 * After the CLI switched to keeping up to 64 instances, the budget grows by those 64 entries, keeping the original MCP source space.
 * Only the memory cap rises - no new queue or timer; new sources past the cap are dropped outright.
 */
export const PROCESS_RESOURCE_MAX_EXTERNAL_SAMPLE_SOURCES = 128;

export interface ExternalAppResourceSample extends AppResourceTotals {
  /**
   * A source's stable key (e.g. CLI instance, MCP source group): used only to overwrite old samples and judge expiry;
   * it enters no ARMS property, so it must not carry a pid, path or workspace identifier.
   */
  sourceKey: string;
  /** The device-level total counts only local processes; remote CLI / MCP samples are dropped outright here. */
  runtimeSurface: ProcessResourceRuntimeSurface;
  /** The source's sampling period; the expiry criterion is no update for 2x the period. Defaults to 60 seconds. */
  intervalMs?: number;
  /** The moment main received that sample. */
  receivedAt: number;
}

interface StoredExternalSample extends AppResourceTotals {
  receivedAt: number;
  expiresAfterMs: number;
}

const latestSamplesBySource = new Map<string, StoredExternalSample>();

function isNonNegativeFinite(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

/** Record an external source's latest sample; an invalid sample is dropped outright, leaving existing totals unaffected. */
export function recordExternalAppResourceSample(sample: ExternalAppResourceSample): void {
  if (sample.runtimeSurface !== "local" || !sample.sourceKey) {
    return;
  }
  if (
    !isNonNegativeFinite(sample.cpuPercent) ||
    !isNonNegativeFinite(sample.rssKbTotal) ||
    !isNonNegativeFinite(sample.processCount) ||
    !Number.isFinite(sample.receivedAt)
  ) {
    return;
  }
  if (
    !latestSamplesBySource.has(sample.sourceKey) &&
    latestSamplesBySource.size >= PROCESS_RESOURCE_MAX_EXTERNAL_SAMPLE_SOURCES
  ) {
    return;
  }

  const intervalMs =
    typeof sample.intervalMs === "number" &&
    Number.isFinite(sample.intervalMs) &&
    sample.intervalMs > 0
      ? sample.intervalMs
      : EXTERNAL_APP_RESOURCE_SAMPLE_DEFAULT_INTERVAL_MS;

  latestSamplesBySource.set(sample.sourceKey, {
    cpuPercent: sample.cpuPercent,
    rssKbTotal: sample.rssKbTotal,
    processCount: sample.processCount,
    receivedAt: sample.receivedAt,
    expiresAfterMs: intervalMs * 2,
  });
}

/** Sum unexpired external sources; drop expired entries along the way, avoiding zombie sources staying resident over long sessions. */
export function collectExternalAppResourceTotals(now: number): AppResourceTotals {
  let totals = createEmptyAppResourceTotals();
  for (const [sourceKey, sample] of latestSamplesBySource) {
    if (now - sample.receivedAt > sample.expiresAfterMs) {
      latestSamplesBySource.delete(sourceKey);
      continue;
    }
    totals = addAppResourceTotals(totals, sample);
  }
  return totals;
}

/** Clear all sources on sampling start/stop, avoiding data crossing sampling sessions. */
export function resetExternalAppResourceSamples(): void {
  latestSamplesBySource.clear();
}
