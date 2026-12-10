/**
 * The types and scheduling of the resource sample source registry.
 *
 * Each source is an independent file adding only one row to the registry; sources know nothing of each other,
 * and one source's sampling failure loses only its own sample (dropped on failure, business never blocked).
 */

import type { ProcessResourceRole } from "@spark/shared";
import type { AppResourceTotals } from "./processResourceAppTotals.js";
import type { DeviceResourceSample } from "./processResourceSystemWindowAggregator.js";
import type { ProcessRoleSample } from "./processResourceWindowAggregator.js";

export interface ProcessResourceSampleContext {
  /** This tick's wall-clock time; sources share one reading, avoiding time drift within a tick. */
  now: number;
  addRoleSample: (sample: ProcessRoleSample) => void;
  /**
   * Sources that contribute only heap readings and do not form a complete role sample use this hook
   * (host / scheduler self-sampling, renderer). The heap merges into that role's complete sample in the same tick;
   * when the role has no complete sample this tick, the reading is dropped - heap is only an added dimension of role events, not enough to open a window on its own.
   */
  addRoleHeapSample: (role: ProcessResourceRole, heapUsedKb: number) => void;
  /**
   * The total of app processes main can enumerate precisely this tick (currently only the Chromium family).
   * Device-level sources read it in the second phase to compute the app total, so this total must not double-count with the external-sample entry.
   */
  addAppProcessTotals: (totals: AppResourceTotals) => void;
  onError?: (sourceId: string, error: unknown) => void;
}

/**
 * The context of device-level sampling (second phase): depends on facts already sampled in the first phase of the same tick.
 * Running the two phases apart means sources need no call ordering or module-level variables to pass values.
 */
export interface ProcessResourceDeviceSampleContext {
  now: number;
  /** The first phase's exact total; null when no source contributed this tick, and no device sample is produced. */
  appProcessTotals: AppResourceTotals | null;
  addDeviceSample: (sample: DeviceResourceSample) => void;
  onError?: (sourceId: string, error: unknown) => void;
}

export interface ProcessResourceSampleSource {
  /** The source identifier, used only for logging and registry uniqueness checks; it enters no event property. */
  readonly id: string;
  /**
   * Called by main every 10-second tick to write this source's current instantaneous facts into the current window.
   *
   * Push-type sources (host/scheduler heap, renderer heap, CLI, MCP) use this hook too:
   * each exports an `ingestXxx(sample)` for the message dispatch point to call, stores its latest sample inside the source module,
   * then hands it to the aggregator in `sample()`. This keeps window-splitting power always on main's flush clock only,
   * sources never need to know each other, and the registry gains only one row.
   */
  sample?: (context: ProcessResourceSampleContext) => void;
  /**
   * Sources that need "facts other sources already sampled in the same tick" use this hook (`perf_system_window`).
   * In the same tick, all `sample` calls run first, then all `sampleDevice` calls.
   */
  sampleDevice?: (context: ProcessResourceDeviceSampleContext) => void;
  /**
   * Called when a normal exit drains a partial window: hand over readings "already received but not yet at their delivery beat" to the window
   * (CLI, and MCP likewise). **Only moving existing facts, no new sampling** - the exit path may not read
   * `getAppMetrics()` again or start any probe.
   */
  flushPending?: (context: ProcessResourceSampleContext) => void;
  /** Clear the source's own cached instantaneous state when sampling stops or restarts, avoiding data crossing sessions. */
  reset?: () => void;
}

export function runProcessResourceSampleSources(
  sources: readonly ProcessResourceSampleSource[],
  context: ProcessResourceSampleContext,
): void {
  for (const source of sources) {
    try {
      source.sample?.(context);
    } catch (error) {
      context.onError?.(source.id, error);
    }
  }
}

export function runProcessResourceDeviceSampleSources(
  sources: readonly ProcessResourceSampleSource[],
  context: ProcessResourceDeviceSampleContext,
): void {
  for (const source of sources) {
    try {
      source.sampleDevice?.(context);
    } catch (error) {
      context.onError?.(source.id, error);
    }
  }
}

export function flushPendingProcessResourceSampleSources(
  sources: readonly ProcessResourceSampleSource[],
  context: ProcessResourceSampleContext,
): void {
  for (const source of sources) {
    try {
      source.flushPending?.(context);
    } catch (error) {
      context.onError?.(source.id, error);
    }
  }
}

export function resetProcessResourceSampleSources(
  sources: readonly ProcessResourceSampleSource[],
): void {
  for (const source of sources) {
    try {
      source.reset?.();
    } catch {
      // reset only discards transient state; a failure does not affect other sources or later sampling.
    }
  }
}
