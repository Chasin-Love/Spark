// ============================================================
// The port's situation section -> GetWorkflowRun output's situation section
// ============================================================
//
// Both sides name and mean fields identically, yet this still **moves field by field** instead of passing through: the output schema is strict, and the day the port
// grows one more field, a pass-through would fail the whole tool call at runtimeOutputSchema validation. Moving field by field pins
// 'what the model surface may see' in one place, and port evolution cannot change it from behind.
//
// Optional fields all use `...(x === undefined ? {} : { x })`: an explicit `undefined` value and absence are two things in
// `toEqual` and JSON serialization, and the model-facing contract is 'unknown means no such key'.

import type {
  DynamicWorkflowRunHealth,
  DynamicWorkflowRunPhaseView,
  DynamicWorkflowRunSubagentAsk,
  DynamicWorkflowRunSubagentView,
  DynamicWorkflowRunSubagentWait,
  GetWorkflowRunHealth,
  GetWorkflowRunPhase,
  GetWorkflowRunSubagent,
  GetWorkflowRunSubagentAsk,
} from "@spark/contracts";
import { GET_WORKFLOW_RUN_ROSTER_LIMITS } from "@spark/contracts";

export function toGetWorkflowRunPhases(
  phases: readonly DynamicWorkflowRunPhaseView[] | undefined,
): GetWorkflowRunPhase[] | undefined {
  // The script declared no stages and none was ever entered => the whole field absent (an empty array reads like 'the stage table is empty').
  if (phases === undefined || phases.length === 0) return undefined;
  return phases.slice(0, GET_WORKFLOW_RUN_ROSTER_LIMITS.maxPhases).map((phase) => ({
    name: phase.name,
    state: phase.state,
    rounds: phase.rounds,
    nodesSettled: phase.nodesSettled,
    nodesRunning: phase.nodesRunning,
    ...(phase.enteredAt === undefined ? {} : { enteredAt: phase.enteredAt }),
    ...(phase.exitedAt === undefined ? {} : { exitedAt: phase.exitedAt }),
  }));
}

/**
 * The roster truncates by {@link GET_WORKFLOW_RUN_ROSTER_LIMITS.maxSubagents} and says 'truncated' aloud:
 * a roster silently short a dozen rows reads like 'this run has only 64 subagents', and that is a falsehood.
 */
export function toGetWorkflowRunSubagents(subagents: readonly DynamicWorkflowRunSubagentView[]): {
  subagents: GetWorkflowRunSubagent[];
  truncated: boolean;
} {
  const kept = subagents.slice(0, GET_WORKFLOW_RUN_ROSTER_LIMITS.maxSubagents);
  return {
    subagents: kept.map((subagent) => ({
      siteId: subagent.siteId,
      ordinal: subagent.ordinal,
      ...(subagent.name === undefined ? {} : { name: subagent.name }),
      state: subagent.state,
      ...(subagent.phaseName === undefined ? {} : { phaseName: subagent.phaseName }),
      ...(subagent.currentAsk === undefined
        ? {}
        : { currentAsk: toCurrentAsk(subagent.currentAsk) }),
      ...(subagent.wait === undefined ? {} : { wait: toWait(subagent.wait) }),
      ...(subagent.parkedOn === undefined ? {} : { parkedOn: subagent.parkedOn }),
      stepsSettled: subagent.stepsSettled,
      stepsFailed: subagent.stepsFailed,
      tokens: subagent.tokens,
      ...(subagent.lastProgressAt === undefined ? {} : { lastProgressAt: subagent.lastProgressAt }),
    })),
    truncated: kept.length < subagents.length,
  };
}

function toCurrentAsk(ask: DynamicWorkflowRunSubagentAsk): GetWorkflowRunSubagentAsk {
  return {
    siteId: ask.siteId,
    ordinal: ask.ordinal,
    ...(ask.actorSeq === undefined ? {} : { actorSeq: ask.actorSeq }),
    ...(ask.instructionsHead === undefined ? {} : { instructionsHead: ask.instructionsHead }),
    ...(ask.startedAt === undefined ? {} : { startedAt: ask.startedAt }),
    // turn / toolCalls absent reads as 'unknown', `0` as 'not one tool called' - old journals have no
    // node-progress, and these two facts must stay distinguishable, so never `?? 0` here.
    ...(ask.turn === undefined ? {} : { turn: ask.turn }),
    ...(ask.toolCalls === undefined ? {} : { toolCalls: ask.toolCalls }),
    ...(ask.lastTool === undefined
      ? {}
      : {
          lastTool: {
            name: ask.lastTool.name,
            ...(ask.lastTool.target === undefined ? {} : { target: ask.lastTool.target }),
            ...(ask.lastTool.at === undefined ? {} : { at: ask.lastTool.at }),
          },
        }),
  };
}

function toWait(wait: DynamicWorkflowRunSubagentWait): NonNullable<GetWorkflowRunSubagent["wait"]> {
  return {
    cause: wait.cause,
    ...(wait.reason === undefined ? {} : { reason: wait.reason }),
    ...(wait.retryAfterMs === undefined ? {} : { retryAfterMs: wait.retryAfterMs }),
    ...(wait.since === undefined ? {} : { since: wait.since }),
  };
}

export function toGetWorkflowRunHealth(health: DynamicWorkflowRunHealth): GetWorkflowRunHealth {
  return {
    ...(health.lastProgressAt === undefined ? {} : { lastProgressAt: health.lastProgressAt }),
    ...(health.stalledSince === undefined ? {} : { stalledSince: health.stalledSince }),
    ...(health.concurrency === undefined
      ? {}
      : {
          concurrency: {
            effective: health.concurrency.effective,
            cap: health.concurrency.cap,
            ...(health.concurrency.reason === undefined
              ? {}
              : { reason: health.concurrency.reason }),
            ...(health.concurrency.since === undefined ? {} : { since: health.concurrency.since }),
          },
        }),
    consecutiveFailures: health.consecutiveFailures,
    cachedSteps: health.cachedSteps,
    // Absent when 0: a terminal run normally has no leftover rows, and `leftover_running=0` reads like an event that happened.
    ...(health.leftoverRunning === undefined || health.leftoverRunning === 0
      ? {}
      : { leftoverRunning: health.leftoverRunning }),
    pendingQuestionsKnown: health.pendingQuestionsKnown,
  };
}
