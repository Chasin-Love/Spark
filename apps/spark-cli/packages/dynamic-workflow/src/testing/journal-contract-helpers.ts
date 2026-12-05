/**
 * Why the fix: journal-contract.ts hit the oxlint max-lines limit (400 lines); the fixtures shared by the topic modules
 * (CAPS / baseRun / logs) are split into this file; the public surface is still exported from journal-contract.ts.
 */

import type { RunRecord, StoredEvent } from "../engine/index.js";

const CAPS = { maxConcurrency: 4 };

export function baseRun(runId: string): RunRecord {
  return { runId, caps: CAPS, spentTokens: 0, status: "running" };
}

/** Extracts the bodies of one page of log events for page-by-page comparison (used by pagination assertions that read plainer regardless of event kind). */
export function logs(events: StoredEvent[]): string[] {
  return events.map((e) => (e.event.type === "log" ? e.event.message : `<${e.event.type}>`));
}
