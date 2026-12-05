// Mirror replay, seeding and the interrupted notice on cold start / session resume.
//
// Three disciplines:
//   1. Runtime state comes **only** from replay: `replayWorkflowRuns` yields the same kind of progress envelopes as live,
//      minted from the journal in sequence order, fed one by one to the shared reducer - an ordered replay of real events does not regress phases (the ban targets
//      synthesizing out-of-order events from summaries; that ban still holds: summaries only fill display names).
//   2. Seeding only moves display names: label / updatedAt; it does not fabricate status or guess resumable (those are state bits, moved by the reducer).
//   3. No second clock: query once on mount and once on app change; no polling, no setInterval.
import React from "react";
import type { TuiCopy } from "@spark/i18n";
import type { WorkflowRunProgressEnvelope } from "@spark/shared/zcode-protocol-v4";
import type { Message } from "./app-model.js";
import type { TuiListWorkflowRuns, TuiReplayWorkflowRuns, TuiWorkflowRunSummary } from "./types.js";
import type { TuiWorkflowRunSeed } from "./app-workflow-mirror.js";

/** Summary -> seed entry. Only moves the display facts the server gives; defaults stay default (no fabricated label). */
export function workflowRunSeedFromSummary(summary: TuiWorkflowRunSummary): TuiWorkflowRunSeed {
  return {
    runId: summary.runId,
    ...(summary.label === undefined ? {} : { label: summary.label }),
    ...(summary.updatedAt === undefined ? {} : { updatedAt: summary.updatedAt }),
  };
}

/** One notice text. Falls back to runId when label is absent - a missing label in the list is a degrade, not an error. */
export function workflowInterruptedNoticeText(seed: TuiWorkflowRunSeed, copy: TuiCopy): string {
  return copy.transcript.workflow.interruptedNotice({
    label: seed.label ?? seed.runId,
    runId: seed.runId,
  });
}

/**
 * Appends the hint line of resumable runs into the transcript. Zero output when there is no run (the Excludes of the spec).
 *
 * Uses a system row instead of a forged user row: this is not something the user said.
 */
export function appendWorkflowInterruptedNotices(
  messages: Message[],
  seeds: readonly TuiWorkflowRunSeed[],
  copy: TuiCopy,
): Message[] {
  if (seeds.length === 0) return messages;
  return [
    ...messages,
    ...seeds.map((seed) => ({
      content: workflowInterruptedNoticeText(seed, copy),
      role: "system" as const,
    })),
  ];
}

/**
 * Runs to hint after startup / `/resume`: the ones the server calls `resumable`.
 *
 * **Deliberately unsorted**: `updatedAt` is a pure display field, and the port comment explicitly forbids the read side from re-sorting by it - sorting is the job of the storage layer
 * (most recently updated first); sorting again on the read side would drift from the server-side tie-break.
 */
export function interruptedWorkflowNotices(
  summaries: readonly TuiWorkflowRunSummary[],
): readonly TuiWorkflowRunSeed[] {
  return summaries.filter((summary) => summary.resumable === true).map(workflowRunSeedFromSummary);
}

/**
 * On mount, replay first, then seed once.
 *
 * Order matters: replay lands first, so cards appear with real step counts; seeding then only adds names. Even if both queries fail, the
 * TUI must still come up - live events will still draw in-flight runs.
 *
 * The callback is called indirectly via ref, and the deps carry only the identities of the two query functions: the args object is new on every render; depending on it directly
 * would make this effect re-run a query per render (that would be a second clock).
 */
export function useWorkflowRunSeeding(input: {
  copy: TuiCopy;
  listWorkflowRuns?: TuiListWorkflowRuns;
  replayWorkflowRuns?: TuiReplayWorkflowRuns;
  /** Runs already in the mirror (this process has received events for them) - replay excludes them. */
  knownRunIds: () => ReadonlySet<string>;
  replay: (envelopes: readonly WorkflowRunProgressEnvelope[]) => void;
  seed: (seeds: readonly TuiWorkflowRunSeed[]) => void;
  setMessages: React.Dispatch<React.SetStateAction<Message[]>>;
}): void {
  const latest = React.useRef(input);
  latest.current = input;
  const { listWorkflowRuns, replayWorkflowRuns } = input;

  React.useEffect(() => {
    if (!listWorkflowRuns && !replayWorkflowRuns) return;
    let cancelled = false;
    void (async () => {
      if (replayWorkflowRuns) {
        try {
          const envelopes = await replayWorkflowRuns({
            excludeRunIds: latest.current.knownRunIds(),
          });
          if (cancelled) return;
          if (envelopes.length > 0) latest.current.replay(envelopes);
        } catch {
          // A replay failure must not keep the TUI from coming up.
        }
      }
      if (!listWorkflowRuns) return;
      let summaries: readonly TuiWorkflowRunSummary[];
      try {
        summaries = await listWorkflowRuns();
      } catch {
        return;
      }
      if (cancelled || summaries.length === 0) return;
      latest.current.seed(summaries.map(workflowRunSeedFromSummary));
      // The order is the server order (most recently updated first) - the port comment forbids read-side re-sorting.
      const resumable = interruptedWorkflowNotices(summaries);
      if (resumable.length === 0) return;
      latest.current.setMessages((current) =>
        appendWorkflowInterruptedNotices(current, resumable, latest.current.copy),
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [listWorkflowRuns, replayWorkflowRuns]);
}
