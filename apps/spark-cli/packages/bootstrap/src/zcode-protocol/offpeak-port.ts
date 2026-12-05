import type { OffPeakPort, OffPeakTaskSummary } from "@spark/contracts";
import {
  sparkOffPeakCreateResultSchema,
  sparkOffPeakListResultSchema,
  zcodeProtocolMethods,
  type SparkOffPeakTaskProtocolSnapshot,
} from "@spark/shared";
import type {
  ZCodeProtocolAgentServerContext,
  ZCodeProtocolSessionRecord,
} from "./server-types.js";

export const OFF_PEAK_CREATE_FROM_OFF_PEAK_RUN_ERROR =
  "Cannot create an idle-time task while running an idle-time task.";
export const OFF_PEAK_CREATE_IN_BOUND_SESSION_ERROR =
  "This session already has a pending idle-time task. Wait for it to finish (or cancel it in Automations) before creating another one here.";
export const OFF_PEAK_CREATE_BOUND_SESSION_CHECK_ERROR =
  "Cannot verify whether this session already has a pending idle-time task; try again later.";

const OFF_PEAK_TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);

/**
 * The Off-Peak protocol port. Tradeoffs versus automation-port:
 * - Only guards against off-peak-round recursive creation (activeOffPeakTaskId); activeAutomationId is not checked - a cron auto round
 *   lets OffPeakCreate through (scheduled derivation of off-peak tasks).
 * - An in-session creation binds the current session (aligned with CronCreate targetTaskId) and resumes this session at dispatch.
 *   The bind guard refuses only "this session already has an unfinished off-peak task" (two unattended prompts grabbing one session); after the task ends, another may be created,
 *   unlike cron permanent one-task-per-session refusal. The decision reuses the offPeak/list minimal snapshot (with sessionId/status),
 *   fail-closed on query failure. The authority of amplification protection is still the server-side ticket quota (POST /ticket 3103).
 * - No runtimeModel/mode/thoughtLevel injected: defaults resolve on the host side
 *   (yolo / last of allowed_models / highest reasoning level); session run state is unrelated to the off-peak whitelist.
 * - The session title is not frozen: what is bound is the user work session, and its title must not be rewritten by the task.
 */
export function createProtocolOffPeakPort(
  context: ZCodeProtocolAgentServerContext,
  resolveOwnSession?: () => ZCodeProtocolSessionRecord | undefined,
): OffPeakPort {
  // A shared connection must not borrow the first workspace; that includes list requests with only automationId or empty params.
  const requestClient: typeof context.requestClient = (...args) => {
    if (!context.sessionWorkspaceRoutingEnabled) return context.requestClient(...args);
    const workspace = resolveOwnSession?.()?.workspace;
    if (!workspace) throw new Error("Session workspace is unavailable");
    const [method, params, schema, ...options] = args;
    return context.requestClient(method, { ...(params as object), workspace }, schema, ...options);
  };
  return {
    async create(input, createContext) {
      const activeSession =
        resolveOwnSession?.() ??
        (createContext?.sessionId ? context.sessions.get(createContext.sessionId) : undefined);
      if (activeSession?.activeOffPeakTaskId?.trim()) {
        // This turn was already dispatched by an off-peak task; creating an off-peak task inside an off-peak round = recursive self-derivation, refused outright.
        // This check is the third layer of depth beyond the turn denylist and the handler offPeakTurn.
        throw new Error(OFF_PEAK_CREATE_FROM_OFF_PEAK_RUN_ERROR);
      }
      const boundSessionId = createContext?.sessionId ?? activeSession?.app.sessionId;
      if (boundSessionId) {
        let bound: boolean;
        try {
          const listed = await requestClient(
            zcodeProtocolMethods.offPeakList,
            {},
            sparkOffPeakListResultSchema,
          );
          bound = listed.tasks.some(
            (task) =>
              task.sessionId === boundSessionId && !OFF_PEAK_TERMINAL_STATUSES.has(task.status),
          );
        } catch (error) {
          context.logger?.warn("Failed to check bound idle-time tasks before OffPeakCreate", {
            errorMessage: error instanceof Error ? error.message : String(error),
            event: "offpeak.create.bound_session_check.failed",
            sessionId: boundSessionId,
          });
          // Unknown must not equal unbound: a brief host/database failure must not reopen "two tasks in one session".
          throw new Error(OFF_PEAK_CREATE_BOUND_SESSION_CHECK_ERROR);
        }
        if (bound) throw new Error(OFF_PEAK_CREATE_IN_BOUND_SESSION_ERROR);
      }
      const result = await requestClient(
        zcodeProtocolMethods.offPeakCreate,
        {
          title: input.title,
          prompt: input.prompt,
          ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.thoughtLevel ? { thoughtLevel: input.thoughtLevel } : {}),
          // Bound to the current session; workspace is still injected host-side from the current session (symmetric with automation/create).
          ...(boundSessionId ? { boundSessionId } : {}),
        },
        sparkOffPeakCreateResultSchema,
      );
      if (!result.ok) {
        // Failure classes pass through verbatim for the handler to translate; degrading to a message string at the port layer is forbidden.
        return {
          ok: false,
          failureStage: result.failureStage,
          errorCategory: result.errorCategory,
          errorCode: result.errorCode,
        };
      }
      return { ok: true, task: toOffPeakTaskSummary(result.task) };
    },
    async list() {
      const result = await requestClient(
        zcodeProtocolMethods.offPeakList,
        {},
        sparkOffPeakListResultSchema,
      );
      return result.tasks.map(toOffPeakTaskSummary);
    },
  };
}

function toOffPeakTaskSummary(input: SparkOffPeakTaskProtocolSnapshot): OffPeakTaskSummary {
  return {
    offPeakTaskId: input.offPeakTaskId,
    title: input.title,
    status: input.status,
    queuePosition: input.queuePosition,
    sessionId: input.sessionId,
    createdAt: input.createdAt,
  };
}
