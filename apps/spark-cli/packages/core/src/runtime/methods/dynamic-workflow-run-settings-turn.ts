// ============================================================
// The GUI 'configure' settings turn: what gets recorded and in what words
// ============================================================
// docs/dynamic-workflow/launch.md 'The settings turn'. Split out of dynamic-workflow-run-settings.ts
// (the 400-line discipline): that file is the order of decisions and side effects; this one is 'how this is told to the model and the session' - enqueueing,
// the two settings' from/to, and the two canonical sentences (the revision produced a new run / took effect in place in the same run).

import type { TraceContext, WorkflowSettingsAmendMeta } from "@spark/contracts";
import type { DynamicWorkflowRunSnapshot } from "@spark/contracts";
import { uuidv7 } from "@spark/shared";
import { createRuntimeCommandId } from "../command-queue.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { boundWorkflowLaunchMeta } from "@spark/contracts";

/** The normalized shape of this run's two settings: absent means default (session model / default concurrency).*/
export interface RunSettings {
  subagentModel?: string;
  maxConcurrency?: number;
}

/**
 * A settings turn is not persisted directly inside command handling: the main agent may be mid-turn and a user message cannot be inserted. Queued into the runtime queue, it runs
 * immediately when idle and waits for the current turn when busy; same priority as notifications, so it lands before any of the new run's notifications (docs/dynamic-workflow/
 * launch.md「The settings turn」）。
 */
export function enqueueSettingsTurn(
  this: AgentRuntimeInternal,
  turn: {
    text: string;
    meta: ReturnType<typeof boundWorkflowLaunchMeta>;
    titleInput: string;
    traceContext: TraceContext;
  },
): void {
  this.enqueueRuntimeCommand({
    branchGeneration: this.branchGeneration,
    createdAt: new Date(),
    id: createRuntimeCommandId(),
    inputId: uuidv7(),
    mode: "control-only-turn",
    priority: "next",
    text: turn.text,
    titleInput: turn.titleInput,
    traceContext: turn.traceContext,
    workflowLaunch: turn.meta,
  });
}

export function fromTo<T>(from: T | undefined, to: T | undefined): { from?: T; to?: T } {
  return { ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }) };
}

/**
 * The settings turn's model-facing canonical sentences (English, not localized - they enter the provider transcript). They name only the settings that changed; each of the two `null`s
 * gets its own sentence. The closing sentence discourages the model from touching this run again: it is already running, and progress comes back as notifications.
 *
 * The two outcomes diverge here, and the verdict is whether `amend.predecessorRunId` is present (absent means took effect in place - the same
 * reading as the metadata): a revision produced a new run, while an in-place concurrency change keeps the same run - written the revision way, the model would go looking for
 * a run B that does not exist.
 */
export function buildSettingsMessageText(input: {
  name?: string;
  previous: string;
  runId: string;
  superseded: boolean;
  amend: WorkflowSettingsAmendMeta;
}): string {
  const inPlace = input.amend.predecessorRunId === undefined;
  const lead = `Changed the settings of workflow run ${input.previous}${input.name === undefined ? "" : ` ("${input.name}")`} from the GUI: ${settingsChangeClauses(input.amend, inPlace).join("; ")}.`;
  const closing =
    "Progress and results arrive as background notifications; do not amend, resume or restart it.";
  if (inPlace) {
    const kept =
      input.amend.maxConcurrency?.to === undefined
        ? `Run ${input.previous} keeps running with no limit`
        : `Run ${input.previous} keeps running under the new limit`;
    return [lead, `${kept}; nothing was stopped and no new run was started.`, closing].join(" ");
  }
  const relation = input.superseded ? "supersedes" : "takes over from";
  return [
    lead,
    `The same script continues as run ${input.runId}, which ${relation} run ${input.previous} and imports everything run ${input.previous} finished as cache.`,
    closing,
  ].join(" ");
}

/**
 * The 'what changed' clause. The took-effect-in-place one must spell out its subject ('at most n of **its subagents**'): on that path
 * no model clause precedes it, so a bare 'at most n of them' has no referent.
 */
function settingsChangeClauses(amend: WorkflowSettingsAmendMeta, inPlace: boolean): string[] {
  const changes: string[] = [];
  const model = amend.subagentModel;
  if (model !== undefined) {
    changes.push(
      model.to === undefined
        ? "its subagents are back on the session model"
        : `its subagents now run on ${model.to}`,
    );
  }
  const bound = amend.maxConcurrency;
  if (bound !== undefined) {
    changes.push(
      bound.to === undefined
        ? "the limit on subagents at once is back to the default"
        : inPlace
          ? `at most ${bound.to} of its subagents run at once`
          : `at most ${bound.to} of them run at once`,
    );
  }
  return changes;
}

/**
 * The two settings on the snapshot. Both are 'absent when unset': no model specified = the session model, and a bound equal to the default concurrency = no bound of its own,
 * so absent means default - the same reading as {@link RunSettings}.
 */
export function runSettingsOfSnapshot(snapshot: DynamicWorkflowRunSnapshot): RunSettings {
  return {
    ...(snapshot.subagentModel === undefined ? {} : { subagentModel: snapshot.subagentModel }),
    ...(snapshot.maxConcurrency === undefined ? {} : { maxConcurrency: snapshot.maxConcurrency }),
  };
}
