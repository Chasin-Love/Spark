import {
  AutomationCreateLimitError,
  hasRelativeDelayMinutes,
  isAutomationCreateLimitError,
  type AutomationPort,
  type CronAutomation,
} from "@spark/contracts";
import {
  parseModelPickerValue,
  sparkAutomationCheckTaskBindingResultSchema,
  sparkAutomationCreateResultSchema,
  sparkAutomationDeleteResultSchema,
  sparkAutomationListResultSchema,
  sparkAutomationPauseResultSchema,
  sparkAutomationUpdateResultSchema,
  forgeProtocolMethods,
  type SparkAutomationProtocol,
} from "@spark/shared";
import {
  ProtocolRequestError,
  type ForgeProtocolAgentServerContext,
  type ForgeProtocolSessionRecord,
} from "./server-types.js";

export const AUTOMATION_CREATE_FROM_AUTOMATION_RUN_ERROR =
  "Cannot create a scheduled task while running a scheduled task.";

export const AUTOMATION_CREATE_IN_BOUND_SESSION_ERROR =
  "Cannot create a scheduled task inside a session that already belongs to a scheduled task. " +
  "Ask the user to start a new chat to create another scheduled task.";

export const AUTOMATION_CREATE_BOUND_SESSION_CHECK_ERROR =
  "Cannot verify whether this session belongs to a scheduled task. Try again later.";

export function createProtocolAutomationPort(
  context: ForgeProtocolAgentServerContext,
  // The owning-session resolver: automation-port is constructed per session and binds directly to "the session
  // record it serves". Avoids depending on a context.sessions lookup - V4/desktop sessions are not necessarily registered in that legacy map,
  // which used to fail activeSession hits and lose permission/thinking levels (the model survived only via the createContext backstop).
  resolveOwnSession?: () => ForgeProtocolSessionRecord | undefined,
): AutomationPort {
  // A shared connection must not borrow the first workspace; this includes list requests with only an automationId or empty parameters.
  const requestClient: typeof context.requestClient = (...args) => {
    if (!context.sessionWorkspaceRoutingEnabled) return context.requestClient(...args);
    const workspace = resolveOwnSession?.()?.workspace;
    if (!workspace) throw new Error("Session workspace is unavailable");
    const [method, params, schema, ...options] = args;
    return context.requestClient(method, { ...(params as object), workspace }, schema, ...options);
  };
  return {
    async create(input, createContext) {
      // Prefer the owning session (the one this tool runs in); fall back to the legacy map by createContext.sessionId.
      const activeSession =
        resolveOwnSession?.() ??
        (createContext?.sessionId ? context.sessions.get(createContext.sessionId) : undefined);
      if (activeSession?.activeAutomationId?.trim()) {
        // The current turn was already dispatched by an automationId; going on with CronCreate would form a recursive scheduled-task chain.
        // This judgment happens inside automation-port, and on a hit protocol automation/create is never called.
        throw new Error(AUTOMATION_CREATE_FROM_AUTOMATION_RUN_ERROR);
      }
      // Desktop interactive input goes straight to the CLI (bypassing the host adapter toolDenylist injection); when an ordinary user
      // keeps typing in a session already attributed to a scheduled task, CronCreate is still registered with no per-turn filter, bypassing
      // All the earlier guards re-create scheduled tasks. Here, at the creation entry, a path-independent backstop by targetTaskId:
      // as long as the current session is already the bound session of some automation (= a scheduled-task session), refuse to create again; an ordinary session
      // has no binding yet at first creation and passes normally. The attribution check must walk the dedicated EXISTS protocol, not read the full list; otherwise
      // a damaged display field of any historical task would make the current session misreport "cannot verify".
      const ownSessionId = createContext?.sessionId ?? activeSession?.app.sessionId;
      if (ownSessionId) {
        let bound: boolean;
        try {
          try {
            const result = await requestClient(
              forgeProtocolMethods.automationCheckTaskBinding,
              { targetTaskId: ownSessionId },
              sparkAutomationCheckTaskBindingResultSchema,
            );
            bound = result.bound;
          } catch (error) {
            if (!(error instanceof ProtocolRequestError && error.code === -32601)) {
              throw error;
            }
            // The protocol version is still 1, and while a new CLI connects to a pre-upgrade or remote old Host, the dedicated attribution
            // method returns -32601. Only "method not found" proves a capability difference, and only then fall back to old-version list filtering;
            // database, transport and protocol errors still go to the outer fail-closed, never misjudged as unbound.
            const legacyResult = await requestClient(
              forgeProtocolMethods.automationList,
              {},
              sparkAutomationListResultSchema,
            );
            bound = legacyResult.automations.some(
              (automation) => automation.targetTaskId === ownSessionId,
            );
          }
        } catch (error) {
          context.logger?.warn("Failed to check bound automations before CronCreate", {
            errorMessage: error instanceof Error ? error.message : String(error),
            event: "automation.create.bound_session_check.failed",
            sessionId: ownSessionId,
          });
          // The session-attribution query is the authorization boundary blocking recursive CronCreate; unknown must not equal unbound,
          // or a brief host / database fault would reopen the creation capability. A query failure must fail closed.
          throw new Error(AUTOMATION_CREATE_BOUND_SESSION_CHECK_ERROR);
        }
        if (bound) {
          throw new Error(AUTOMATION_CREATE_IN_BOUND_SESSION_ERROR);
        }
      }
      // The CronCreate tool context carried only part of the config, losing permission or thinking levels across layers.
      // The protocol boundary reads the active runtime by sessionId, ensuring what is saved is the config the user saw when triggering the tool.
      // A scheduled task inherits only the session stable Selection: single-round executions like speed-up cards walk modelExecution
      // (selectionScope=execution) and never rewrite the Session Selection, so what is read here is never a
      // turn-only model, and no persistent/temporary split read paths are needed.
      const runtimeModelSelection =
        activeSession?.app.runtime.getSessionModelSelection() ??
        (() => {
          try {
            return createContext?.model ? parseModelPickerValue(createContext.model) : undefined;
          } catch {
            return undefined;
          }
        })();
      const runtimeMode = activeSession?.app.getMode();
      const hasIntervalCarrier = input.intervalUnit !== undefined && input.interval !== undefined;
      let result;
      try {
        result = await requestClient(
          forgeProtocolMethods.automationCreate,
          {
            // Relative time is not converted by the model into an absolute moment; the compatibility protocol still requires cronExpr, and the service layer overwrites the placeholder with the real clock.
            // A `!== null` test would misroute an ordinary cron call omitting delayMinutes onto the relative branch,
            // forcing recurring=false; the only measure of a relative task is hasRelativeDelayMinutes (an explicit number).
            cronExpr: input.cron ?? "* * * * *",
            ...(hasRelativeDelayMinutes(input) ? { relativeDelayMinutes: input.delayMinutes } : {}),
            prompt: input.prompt,
            title: input.title,
            recurring: hasRelativeDelayMinutes(input)
              ? false
              : hasIntervalCarrier
                ? true
                : (input.recurring ?? true),
            // workspace is still injected by the protocol server from the current session.
            ...(runtimeModelSelection ? { modelSelection: runtimeModelSelection } : {}),
            ...(runtimeMode ? { mode: runtimeMode === "auto" ? "build" : runtimeMode } : {}),
            ...(createContext?.sessionId ? { targetTaskId: createContext.sessionId } : {}),
            ...(activeSession?.activeBotDeliveryTarget
              ? { botDeliveryTarget: activeSession.activeBotDeliveryTarget }
              : {}),
            ...(hasIntervalCarrier
              ? {
                  // A newly created carrier does not pass a bounded ceiling through; the create protocol has no maxRuns=null clearing semantics.
                  intervalUnit: input.intervalUnit,
                  interval: input.interval,
                }
              : input.maxRuns !== undefined
                ? { maxRuns: input.maxRuns }
                : {}),
          },
          sparkAutomationCreateResultSchema,
        );
      } catch (error) {
        if (!isAutomationCreateLimitError(error)) throw error;
        // A protocol error used to enter the tool loop as a plain Error, and the model would take the deletion suggestion inside as
        // an executable recovery step, looping CronList/CronDelete/CronCreate. Mapped into a stable domain error,
        // core can close the current turn tool-recovery boundary without depending on the shared implementation.
        throw new AutomationCreateLimitError(
          error instanceof Error ? error.message : String(error),
          error,
        );
      }
      const automation = toCronAutomation(result.automation);
      const title = automation.title.trim();
      if (activeSession && title.length > 0) {
        try {
          // An in-session CronCreate creates the automation in the first reply round, but the first message also triggers the
          // session_title sidecar, which can arrive late and generate a title from the assistant explanation, turning the title into "I cannot...".
          // On CronCreate success the current session title is pinned to the automation title, blocking a generated title from overwriting it.
          await activeSession.app.setCustomSessionTitle({
            title,
            traceContext: activeSession.traceContext,
          });
        } catch (error) {
          context.logger?.warn("Failed to freeze session title after CronCreate", {
            errorMessage: error instanceof Error ? error.message : String(error),
            event: "automation.session_title_freeze.failed",
            sessionId: createContext?.sessionId,
          });
        }
      }
      return automation;
    },
    async update(input) {
      const hasIntervalCarrier = input.intervalUnit !== undefined && input.interval !== undefined;
      const result = await requestClient(
        forgeProtocolMethods.automationUpdate,
        {
          automationId: input.id,
          ...(input.title !== undefined ? { title: input.title } : {}),
          ...(input.cron !== undefined ? { cronExpr: input.cron } : {}),
          ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
          ...(hasIntervalCarrier
            ? {
                // A historical one-shot task passing only the carrier would keep recurring=false and be marked
                // completed by the repository after the first dispatch. The carrier must atomically switch to infinite recurrence at the protocol boundary.
                recurring: true,
                maxRuns: null,
                intervalUnit: input.intervalUnit,
                interval: input.interval,
              }
            : {
                ...(input.recurring !== undefined ? { recurring: input.recurring } : {}),
                ...(input.maxRuns !== undefined ? { maxRuns: input.maxRuns } : {}),
              }),
        },
        sparkAutomationUpdateResultSchema,
      );
      return toCronAutomation(result.automation);
    },
    async list() {
      const result = await requestClient(
        forgeProtocolMethods.automationList,
        {},
        sparkAutomationListResultSchema,
      );
      return result.automations.map(toCronAutomation);
    },
    async delete(input) {
      const result = await requestClient(
        forgeProtocolMethods.automationDelete,
        { automationId: input.id },
        sparkAutomationDeleteResultSchema,
      );
      return result.deleted;
    },
    async pause(input) {
      // The target id is injected by the core executor from the loop automationId and only passed through here for the Host conditional pause;
      // an old Host not knowing automation/pause returns -32601, bubbled directly as a tool error, no backstop.
      const result = await requestClient(
        forgeProtocolMethods.automationPause,
        { automationId: input.id },
        sparkAutomationPauseResultSchema,
      );
      return result.paused;
    },
  };
}

function normalizeCronAutomationMode(
  mode: SparkAutomationProtocol["mode"],
): CronAutomation["mode"] {
  switch (mode) {
    case undefined:
      return undefined;
    case "plan":
    case "edit":
    case "guarded":
    case "yolo":
    case "build":
      return mode;
    case "dontAsk":
    case "bypassPermissions":
      return "yolo";
    case "default":
    case "auto":
    case "acceptEdits":
    case "autoEdit":
      return "build";
    default: {
      const exhaustiveMode: never = mode;
      return exhaustiveMode;
    }
  }
}

function toCronAutomation(input: SparkAutomationProtocol): CronAutomation {
  return {
    automationId: input.automationId,
    title: input.title,
    cronExpr: input.cronExpr,
    prompt: input.prompt,
    enabled: input.enabled,
    lifecycleStatus: input.lifecycleStatus,
    nextRunAt: input.nextRunAt,
    lastRunAt: input.lastRunAt,
    runCount: input.runCount,
    recurring: input.recurring,
    maxRuns: input.maxRuns,
    modelSelection: input.modelSelection,
    // Explicitly degraded by the established session permission semantics; a new mode added to the protocol later is forced into sync handling by the exhaustiveness check.
    mode: normalizeCronAutomationMode(input.mode),
    // Pass through the authoritative scheduleRule; session cards must read this field to show real intervals cron cannot express
    // (such as every 50 hours, every 40 days), otherwise only a wrong display like "minute 00 of every hour" can be inferred from the compat cronExpr.
    scheduleRule: input.scheduleRule,
  };
}
