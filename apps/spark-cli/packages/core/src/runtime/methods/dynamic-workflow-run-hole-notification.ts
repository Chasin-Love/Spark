// ============================================================
// `hole-reached` -> one model-visible in-run notification (the gap)
// ============================================================
// docs/dynamic-workflow/transcript-and-notifications.md's `hole` payload and 'What the model reads'; engine side,
// apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md「Holes」。
//
// split out of dynamic-workflow-run-progress.ts (the 400-line gate), same layer and same three disciplines as the escalation / stall emitters there:
// **exactly one notification per `hole-reached`** (this one does not resend itself; while nobody fills it, the state-minted reminder in dynamic-workflow-blocked-reminder.ts
// takes over, and the always-queryable fallback is GetWorkflowRun's `holes`);
// **`hole-filled` sends no notification** (the filler is the main agent itself, and the receipt is already that tool call's result); **never throw**
// (this is an observation surface; the run's truth is the journal).
//
// One difference from the other two: the event payload carries only the site, name and prompt, while the notification must also speak the type, draft path and line numbers, and the
// surrounding phases - compilation products that live on the snapshot's `holes[]` and `scriptPath`. So the port snapshot is read once here (bounded:
// one read per gap); when the port is absent or unreadable it falls back to what the payload itself can say, and the notification still goes out, just a few sentences shorter.

import type { DynamicWorkflowRunHole } from "@spark/contracts";
import type { DynamicWorkflowRunProgressPayload, TraceContext } from "../deps.js";
import { formatWorkflowHoleNotification } from "../../runtime-task/workflow-notification-copy.js";
import type { AgentRuntimeInternal } from "../internal.js";

/** The gap-arrived event kind (the engine's `RunEvent.type`).*/
export const HOLE_REACHED_EVENT_TYPE = "hole-reached";

/** The bound on prompt in the manifest payload and the notification (spec: 4000 chars, truncated ending with `...`, the same bound as the escalation notification).*/
const WORKFLOW_HOLE_PROMPT_MAX_CHARS = 4_000;
const PROMPT_ELLIPSIS = "…";

export async function notifyHoleReached(
  this: AgentRuntimeInternal,
  payload: DynamicWorkflowRunProgressPayload,
  traceContext: TraceContext,
): Promise<void> {
  if (payload.eventType !== HOLE_REACHED_EVENT_TYPE) return;
  const instance = payload.payload.instance as Record<string, unknown> | undefined;
  const siteId = stringField(instance, "siteId");
  const ordinal = numberField(instance, "ordinal");
  const name = stringField(payload.payload, "name");
  if (siteId === undefined || ordinal === undefined || name === undefined) {
    this.logger?.warn?.("Dynamic workflow hole notification skipped: malformed payload", {
      event: "dynamic_workflow.hole.notification_skipped",
      module: "core.runtime",
      runId: payload.runId,
      sequence: payload.sequence,
    });
    return;
  }

  const snapshot = await readHoleSnapshot(this, payload.runId, siteId, ordinal);
  // The display-name fallback chain shares its source with the other two notifications: registry entry's description -> runId.
  const runLabel = this.runtimeTaskRegistry.get(payload.runId)?.description ?? payload.runId;
  const prompt = boundPrompt(stringField(payload.payload, "prompt"));
  // Type, line numbers and surrounding phases come from the snapshot's gap entry; when the payload carries them too (a future engine version), the payload wins.
  const type = stringField(payload.payload, "type") ?? snapshot.hole?.type ?? "unknown";
  const line = numberField(payload.payload, "line") ?? snapshot.hole?.line;
  const before = stringField(payload.payload, "before") ?? snapshot.hole?.before;
  const after = stringField(payload.payload, "after") ?? snapshot.hole?.after;
  const draftPath = stringField(payload.payload, "draftPath") ?? snapshot.scriptPath;
  const reachedAt = numberField(payload.payload, "reachedAt") ?? snapshot.hole?.since;

  const facts = {
    ...(prompt === undefined ? {} : { prompt }),
    ...(draftPath === undefined ? {} : { draftPath }),
    ...(line === undefined ? {} : { line }),
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
  };
  this.enqueueBackgroundTaskNotification({
    originMeta: {
      backgroundSource: "workflow",
      title: runLabel,
      // workId = runId: the same display anchor as this run's other notifications.
      workId: payload.runId,
      // The manifest payload (hole judgment branch): the GUI's gap rows flip through three live states by the run projection's `holes`.
      workflowNotification: {
        kind: "hole",
        siteId,
        ordinal,
        name,
        type,
        ...facts,
        ...(reachedAt === undefined ? {} : { reachedAt }),
      },
    },
    // taskId lets the notification inherit the run's branchGeneration (fencing for late notifications); the fallback after a drop is a snapshot query.
    taskId: payload.runId,
    text: formatWorkflowHoleNotification({
      runLabel,
      runId: payload.runId,
      holeId: siteId,
      name,
      type,
      ...facts,
    }),
    traceContext,
  });
}

/** Read the snapshot once for this gap's entry and draft path; port absent / read failed / no entry all just mean 'none'.*/
async function readHoleSnapshot(
  runtime: AgentRuntimeInternal,
  runId: string,
  siteId: string,
  ordinal: number,
): Promise<{ hole?: DynamicWorkflowRunHole; scriptPath?: string }> {
  const port = runtime.dynamicWorkflowRunPort;
  if (port === undefined) return {};
  try {
    const snapshot = await port.getTask(runId);
    if (snapshot === undefined) return {};
    const holes = snapshot.holes ?? [];
    const hole =
      holes.find((entry) => entry.siteId === siteId && entry.ordinal === ordinal) ??
      holes.find((entry) => entry.siteId === siteId);
    return {
      ...(hole === undefined ? {} : { hole }),
      ...(snapshot.scriptPath === undefined ? {} : { scriptPath: snapshot.scriptPath }),
    };
  } catch (error) {
    runtime.logger?.warn?.("Dynamic workflow hole notification: snapshot read failed", {
      event: "dynamic_workflow.hole.snapshot_failed",
      module: "core.runtime",
      runId,
      error: error instanceof Error ? error.message : String(error),
    });
    return {};
  }
}

/** The prompt bound: past it, truncate to the cap and end with `...` (back off one more code unit when the tail lands mid surrogate pair).*/
function boundPrompt(prompt: string | undefined): string | undefined {
  if (prompt === undefined) return undefined;
  if (prompt.length <= WORKFLOW_HOLE_PROMPT_MAX_CHARS) return prompt;
  let head = prompt.slice(0, WORKFLOW_HOLE_PROMPT_MAX_CHARS - PROMPT_ELLIPSIS.length);
  const last = head.charCodeAt(head.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
  return `${head}${PROMPT_ELLIPSIS}`;
}

function stringField(record: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = record?.[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function numberField(record: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = record?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
