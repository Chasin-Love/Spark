/**
 * v168: decides when the real app is quiet enough for the welcome overlay to dissolve into it.
 * Pure function, so it can be tested. Times are in ms on one clock.
 */
export interface SettleInput {
  now: number;
  /** When the page's own "ready" flag was seen. */
  readyAt: number;
  /** Last time the page changed size by more than about 2 %, or the main process stalled more than 120 ms. */
  lastChange: number;
  /** True once the workspace read (the biggest home-page call) has finished. */
  workspaceReadDone: boolean;
  /** Time of the newest key home call (workspace read, conversation command/query/subscribe), 0 if none. */
  lastKeyCall: number;
}

export interface SettleResult {
  done: boolean;
  outcome: string;
}

export const SETTLE_CAP_MS = 6000;

export function settleDecision(i: SettleInput): SettleResult {
  const quiet = i.now - i.lastChange >= 800;
  if (i.workspaceReadDone && i.lastKeyCall > 0 && i.now - i.lastKeyCall >= 900 && quiet) {
    return { done: true, outcome: "workspace read done, last key call 0.9 s ago, page quiet 0.8 s" };
  }
  if (!i.workspaceReadDone && i.now - i.readyAt >= 4500 && quiet) {
    return { done: true, outcome: "no workspace read seen, 4.5 s passed, page quiet 0.8 s" };
  }
  if (i.now - i.readyAt >= SETTLE_CAP_MS) {
    return { done: true, outcome: "cap reached" };
  }
  return { done: false, outcome: "waiting" };
}
