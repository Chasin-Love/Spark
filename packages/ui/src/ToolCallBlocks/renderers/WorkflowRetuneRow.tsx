// ============================================================
// The row in the transcript for an in-place revision (docs/dynamic-workflow/concurrency.md)
// ============================================================
// When only the concurrency ceiling changes and the run is in flight, `AmendWorkflow` does not compile or mint a new run; it only changes that run's ceiling. So
// this row has no card to draw: that run's card lives in the round where it started, and drawing another would read as a second run; meanwhile the original static card
// would show "validated - amending run X - script unchanged", three things none of which happened.
//
// What is drawn is exactly the settings row the GUI "configure" action left (`WorkflowSettingsChangeRow`), word for word - the same thing should not read two ways
// depending on who initiated it. The only difference is that it is **clickable**: the tool row is this model step's landing point, and the user gets back to that run from here.

import type { WorkflowSettingsAmendMeta } from "@spark/shared/forge-protocol-v4";
import { WorkflowSettingsChangeRow } from "@/components/workflow-timeline/WorkflowSettingsChangeRow.js";

/**
 * The number in the input -> that block of metadata on the settings round. The two are two notations for the same thing (the GUI uses round metadata, the tool uses
 * input); once mapped to the same shape, the wording has a single implementation.
 *
 * `requested` is the number **the model sent** (readWorkflowRetuneCall). It has no cap - the default concurrency D is a starting point, not a
 * ceiling; a number above D is the effective number. So D (the metadata's `ceiling` key, a name older than "default concurrency")
 * is handed to the wording rule alongside it: `workflowSettingsChangeSegments` treats `to === D` and an absent `to` the same, both read
 * "ceiling restored to default" (equal to default = this run has no bound of its own), and other numbers read literally. When D is unknown (that run has been
 * evicted from the projection, or an old CLI never sent it), only the requested value can be read.
 *
 * `from` is not filled: the input does not know what it was before, and this row's wording only reads `to`. `predecessorRunId` is likewise not filled -
 * an in-place change has no predecessor (workflow-row-meta.ts).
 */
function retuneAsAmendMeta(
  requested: number | null,
  defaultConcurrency: number | undefined,
): WorkflowSettingsAmendMeta {
  return {
    maxConcurrency: requested === null ? {} : { to: requested },
    ...(defaultConcurrency === undefined ? {} : { ceiling: defaultConcurrency }),
  };
}

export function WorkflowRetuneRow({
  defaultConcurrency,
  onOpen,
  requested,
  runId,
}: {
  /** The default concurrency D (that run's projection reading `run.concurrencyCeiling`); absent when unknown. */
  defaultConcurrency?: number;
  /** Opens this run's details page; when the host does not provide it (read-only surface, gray rollout off) this row is just a record. */
  onOpen?: () => void;
  requested: number | null;
  runId: string;
}) {
  const row = (
    <WorkflowSettingsChangeRow amend={retuneAsAmendMeta(requested, defaultConcurrency)} />
  );
  if (onOpen === undefined) {
    return (
      <div data-testid="workflow-retune-row" data-workflow-retune-run-id={runId}>
        {row}
      </div>
    );
  }
  return (
    <button
      className="flex w-full min-w-0 cursor-pointer rounded-md px-1 text-left transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring/40"
      data-testid="workflow-retune-row"
      data-workflow-retune-run-id={runId}
      onClick={onOpen}
      type="button"
    >
      {row}
    </button>
  );
}
