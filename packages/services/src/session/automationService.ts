import { assertValidAutomationScheduleRule } from "#src/session/automationCronValidation.js";
export { InvalidAutomationScheduleRuleError } from "#src/session/automationCronValidation.js";
import type {
  ProjectExecutionSnapshot,
  SparkAutomation,
  SparkAutomationCreateParams,
  SparkAutomationRun,
  SparkAutomationUpdateParams,
} from "@spark/shared";
import { resolveWorkspaceKey } from "@spark/shared";
import { AutomationRepo } from "#src/session/automationRepo.js";
import {
  assertValidAutomationIntervalCarrier,
  forceIntervalCarrierRecurring,
} from "#src/session/automationIntervalCarrier.js";
export { InvalidAutomationIntervalCarrierError } from "#src/session/automationIntervalCarrier.js";
import {
  buildIntervalScheduleRule,
  buildRelativeDelaySchedule,
  computeInitialAutomationNextRunAt,
  computeAutomationNextRunAt,
  inferMinuteIntervalScheduleRule,
  isValidCronExpr,
  scheduleRuleDefinition,
} from "#src/session/automationCron.js";

/** Workspace attribution of write/single-read operations; used for cross-workspace isolation validation. */
export interface AutomationWorkspaceScope {
  workspacePath: string;
  workspaceIdentity?: string;
}

/** scope -> workspaceKey; undefined by default (no attribution filter, for scheduler/host cross-workspace use). */
function resolveScopeKey(scope?: AutomationWorkspaceScope): string | undefined {
  if (!scope?.workspacePath) return undefined;
  return resolveWorkspaceKey({
    workspacePath: scope.workspacePath,
    workspaceIdentity: scope.workspaceIdentity,
  });
}

/** Invalid cron expression error (for the management layer to return displayable info to the UI). */
export class InvalidCronExprError extends Error {
  constructor(cronExpr: string) {
    super(`Invalid cron expression: ${cronExpr}`);
    this.name = "InvalidCronExprError";
  }
}

/** Illegal bounded-count update error; used to block contradictory state writes that would wrongly end a still-running task. */
export class InvalidAutomationMaxRunsUpdateError extends Error {
  constructor(message = "When clearing maxRuns, recurring=true must be set in the same update") {
    super(message);
    this.name = "InvalidAutomationMaxRunsUpdateError";
  }
}

/** Relative delay is only for one-shot tasks, and the schedule rule is generated from the server's real clock. */
export class InvalidAutomationRelativeDelayError extends Error {
  constructor(message: string) {
    super(`Invalid relative-time scheduled task: ${message}`);
    this.name = "InvalidAutomationRelativeDelayError";
  }
}

/**
 * automation management service: wraps AutomationRepo, responsible for cron semantics (validation / next-time computation) + lifecycle recompute.
 * The repo only stores; the cron-related business lives here: "compute next_run_at on create", "recompute on cron_expr change", "recompute lifecycle on recurring/max_runs change",
 * "recompute on restart", etc., for the UI management surface / RPC.
 */
export class AutomationService {
  constructor(
    private readonly repo: AutomationRepo = new AutomationRepo(),
    private readonly prepareProjectExecution?: (
      projectId: string,
    ) => Promise<ProjectExecutionSnapshot>,
  ) {}

  async create(params: SparkAutomationCreateParams): Promise<SparkAutomation> {
    const createdAt = Date.now();
    const relativeDelayMinutes = params.relativeDelayMinutes;
    if (
      relativeDelayMinutes !== undefined &&
      (!Number.isInteger(relativeDelayMinutes) ||
        relativeDelayMinutes < 1 ||
        relativeDelayMinutes > 525_600)
    ) {
      throw new InvalidAutomationRelativeDelayError("delayMinutes must be an integer from 1 to 525600");
    }
    if (relativeDelayMinutes !== undefined && params.recurring) {
      throw new InvalidAutomationRelativeDelayError("A relative delay task must set recurring=false");
    }
    if (relativeDelayMinutes !== undefined && params.maxRuns !== undefined) {
      throw new InvalidAutomationRelativeDelayError("A relative delay task always runs exactly once and cannot set maxRuns");
    }
    if (relativeDelayMinutes !== undefined && params.scheduleRule) {
      throw new InvalidAutomationRelativeDelayError("delayMinutes and scheduleRule cannot be submitted together");
    }
    const intervalUnit = params.intervalUnit;
    const interval = params.interval;
    assertValidAutomationIntervalCarrier({
      intervalUnit,
      interval,
      scheduleRule: params.scheduleRule,
      relativeDelayMinutes,
      recurring: params.recurring,
      maxRuns: params.maxRuns,
    });
    // The carrier is only used for this normalization and must not pass through to the repository as an undefined persisted field.
    const {
      relativeDelayMinutes: _relativeDelayMinutes,
      intervalUnit: _intervalUnit,
      interval: _interval,
      ...persistedParams
    } = params;
    // When the model only knows the date it guesses the current moment itself, turning "in 3 minutes" into two hours later or a past time.
    // Relative time must be anchored by the domain layer from the real Date.now(); never trust the model's converted absolute cron.
    const relativeNormalizedParams =
      relativeDelayMinutes === undefined
        ? persistedParams
        : {
            ...persistedParams,
            ...buildRelativeDelaySchedule(relativeDelayMinutes, createdAt),
            recurring: false,
          };
    // Session-side custom repeat carrier normalization: assemble intervalUnit+interval + a compatible cron into the authoritative scheduleRule,
    // the real interval is carried by scheduleRule, and cronExpr is display-only. The anchor uses the server's real creation moment (same as relativeDelay).
    const normalizedParams =
      intervalUnit !== undefined && interval !== undefined
        ? {
            ...relativeNormalizedParams,
            // The carrier must be an infinite loop, so legacy clients / internal calls cannot write the contradictory state of completing on first dispatch.
            recurring: true,
            maxRuns: undefined,
            scheduleRule: buildIntervalScheduleRule(
              intervalUnit,
              interval,
              relativeNormalizedParams.cronExpr,
              createdAt,
            ),
          }
        : relativeNormalizedParams;
    if (!isValidCronExpr(normalizedParams.cronExpr)) {
      throw new InvalidCronExprError(normalizedParams.cronExpr);
    }
    // computeScheduleRuleNextRunAt used to silently fix interval=0 and returned null for oversized intervals,
    // so illegal rules were still persisted as active. Refuse at the domain layer before writing; never rely on the UI selector as fallback.
    if (normalizedParams.scheduleRule) {
      assertValidAutomationScheduleRule(normalizedParams.scheduleRule);
    }
    // A standard `*/N` cron aligns to wall-clock ticks: creating "every 10 minutes" at 11:46 fires early at 11:50.
    // Product semantics count from the creation moment, so when no explicit rule exists the domain layer adds the minute anchor.
    const scheduleRule = normalizedParams.scheduleRule
      ? { ...normalizedParams.scheduleRule, anchorAt: createdAt }
      : inferMinuteIntervalScheduleRule(normalizedParams.cronExpr, createdAt);
    const createParams = scheduleRule ? { ...normalizedParams, scheduleRule } : normalizedParams;
    // A five-field cron has no year; if a one-shot fixed month/day task just misses its target minute during creation,
    // a plain nextRun rolls to the next year. The first computation only compensates sub-minute cross-minute error; stale targets are refused before writing.
    const nextRunAt = computeInitialAutomationNextRunAt(createParams, createdAt);
    const endedBeforeFirstRun =
      createParams.endAt !== undefined && (nextRunAt ?? Infinity) > createParams.endAt;
    let execution: ProjectExecutionSnapshot | undefined;
    if (createParams.projectId) {
      if (createParams.targetTaskId) throw new Error("project.bound-task");
      if (!this.prepareProjectExecution) throw new Error("project.creation-unavailable");
      execution = await this.prepareProjectExecution(createParams.projectId);
    }
    return this.repo.create(
      { ...createParams, ...execution },
      {
        nextRunAt: endedBeforeFirstRun ? null : nextRunAt,
        ...(endedBeforeFirstRun ? { lifecycleStatus: "completed" as const } : {}),
      },
    );
  }

  async list(scope?: {
    workspacePath?: string;
    workspaceIdentity?: string;
  }): Promise<SparkAutomation[]> {
    return this.repo.list(scope);
  }

  async hasTaskBinding(scope: {
    workspacePath: string;
    workspaceIdentity?: string;
    targetTaskId: string;
  }): Promise<boolean> {
    return this.repo.hasTaskBinding(scope);
  }

  async get(
    automationId: string,
    scope?: AutomationWorkspaceScope,
  ): Promise<SparkAutomation | null> {
    return this.repo.get(automationId, resolveScopeKey(scope));
  }

  async update(
    automationId: string,
    params: SparkAutomationUpdateParams,
    scope?: AutomationWorkspaceScope,
  ): Promise<SparkAutomation | null> {
    const workspaceKey = resolveScopeKey(scope);
    const existing = await this.repo.get(automationId, workspaceKey);
    if (!existing) return null;

    if (params.scheduleRule) assertValidAutomationScheduleRule(params.scheduleRule);

    // Session-side custom repeat carrier validation: intervalUnit+interval must be paired and limited to 1-200, and are mutually exclusive with a directly passed scheduleRule.
    const { intervalUnit, interval, scheduleRule: directScheduleRule, ...restParams } = params;
    // `undefined` means no change, `null` means explicitly clear the existing rule; the two must not be conflated after destructuring.
    // Merging with `??` would treat `scheduleRule: null` as not passed, leaving the user unable to restore plain cron scheduling.
    const hasDirectScheduleRule = directScheduleRule !== undefined;
    assertValidAutomationIntervalCarrier({
      intervalUnit,
      interval,
      scheduleRule: hasDirectScheduleRule ? directScheduleRule : undefined,
      recurring: restParams.recurring,
      maxRuns: restParams.maxRuns,
    });
    const hasIntervalCarrier = intervalUnit !== undefined && interval !== undefined;

    // Converting maxRuns=null to undefined and then computing by the one-shot cap of 1
    // would silently turn an already-run bounded task into completed. Clearing the cap must commit atomically with switching to infinite loop.
    if (!hasIntervalCarrier && restParams.maxRuns === null && restParams.recurring !== true) {
      throw new InvalidAutomationMaxRunsUpdateError();
    }

    const nextRecurring = hasIntervalCarrier ? true : (restParams.recurring ?? existing.recurring);
    if (nextRecurring && typeof restParams.maxRuns === "number") {
      throw new InvalidAutomationMaxRunsUpdateError("An endless recurring task cannot set a finite maxRuns");
    }

    // When a bounded task submits only recurring=true, the old maxRuns is kept as-is by repo.update,
    // forming the contradictory hidden state "infinite loop + bounded cap". The domain layer uniformly backfills null, compatible with legacy clients and atomically clearing the old cap;
    // it also fixes existing dirty data of the same kind along the way.
    const normalizedParams: SparkAutomationUpdateParams = hasIntervalCarrier
      ? forceIntervalCarrierRecurring(restParams)
      : nextRecurring &&
          restParams.maxRuns === undefined &&
          (restParams.recurring === true || existing.maxRuns !== undefined)
        ? { ...restParams, maxRuns: null }
        : restParams;

    const options: {
      nextRunAt?: number | null;
      lifecycleStatus?: SparkAutomation["lifecycleStatus"];
      resetRetry?: boolean;
    } = {};

    // Changing cron_expr: validate + recompute next_run_at from now + clear retry state.
    const cronChanged =
      normalizedParams.cronExpr !== undefined && normalizedParams.cronExpr !== existing.cronExpr;
    if (normalizedParams.cronExpr !== undefined && !isValidCronExpr(normalizedParams.cronExpr)) {
      throw new InvalidCronExprError(normalizedParams.cronExpr);
    }
    const updatedAt = Date.now();
    const effectiveCron = normalizedParams.cronExpr ?? existing.cronExpr;
    // Session-side long-interval carrier normalization: assemble intervalUnit+interval + a compatible cron into the authoritative scheduleRule.
    // The carrier case must re-anchor (anchorAt=updatedAt); the later explicitScheduleRule "keep the old anchor when the rule is unchanged"
    // judgment is meaningless for a carrier: submitting a carrier means the user wants to reset the interval, so uniformly re-time from this save.
    const carrierScheduleRule = hasIntervalCarrier
      ? buildIntervalScheduleRule(intervalUnit, interval, effectiveCron, updatedAt)
      : undefined;
    const effectiveDirectScheduleRule = hasDirectScheduleRule
      ? directScheduleRule
      : carrierScheduleRule;
    const normalizedWithSchedule: SparkAutomationUpdateParams =
      effectiveDirectScheduleRule !== undefined
        ? { ...normalizedParams, scheduleRule: effectiveDirectScheduleRule }
        : normalizedParams;
    if (effectiveDirectScheduleRule) {
      assertValidAutomationScheduleRule(effectiveDirectScheduleRule);
    }
    const explicitScheduleRule = effectiveDirectScheduleRule
      ? {
          ...effectiveDirectScheduleRule,
          // When the rule content is unchanged and only other fields are saved, keep the original anchor; only a real frequency change re-times from this save.
          anchorAt:
            existing.scheduleRule &&
            scheduleRuleDefinition(existing.scheduleRule) ===
              scheduleRuleDefinition(effectiveDirectScheduleRule)
              ? existing.scheduleRule.anchorAt
              : updatedAt,
        }
      : effectiveDirectScheduleRule;
    // When cron changed but the caller passed no explicit scheduleRule, the old rule must not keep overriding the new cron; minute intervals re-anchor
    // from this modification time, and other crons clear the old rule and restore calendar cron semantics.
    const inferredScheduleRule =
      cronChanged && effectiveDirectScheduleRule === undefined
        ? inferMinuteIntervalScheduleRule(effectiveCron, updatedAt)
        : undefined;
    const effectiveScheduleRule =
      effectiveDirectScheduleRule === undefined
        ? cronChanged
          ? inferredScheduleRule
          : existing.scheduleRule
        : (explicitScheduleRule ?? undefined);
    const updateParams =
      cronChanged && effectiveDirectScheduleRule === undefined
        ? { ...normalizedWithSchedule, scheduleRule: inferredScheduleRule ?? null }
        : effectiveDirectScheduleRule === undefined
          ? normalizedWithSchedule
          : { ...normalizedWithSchedule, scheduleRule: explicitScheduleRule ?? null };
    if (
      cronChanged ||
      normalizedParams.endAt !== undefined ||
      effectiveDirectScheduleRule !== undefined
    ) {
      options.nextRunAt = computeAutomationNextRunAt(
        {
          cronExpr: effectiveCron,
          scheduleRule: effectiveScheduleRule,
        },
        updatedAt,
      );
      options.resetRetry = true;
    }

    const effectiveEndAt =
      normalizedParams.endAt === undefined ? existing.endAt : (normalizedParams.endAt ?? undefined);
    if (
      effectiveEndAt !== undefined &&
      (options.nextRunAt ?? existing.nextRunAt ?? Infinity) > effectiveEndAt
    ) {
      options.nextRunAt = null;
      options.lifecycleStatus = "completed";
    } else if (
      normalizedParams.endAt !== undefined &&
      (existing.lifecycleStatus === "completed" || existing.lifecycleStatus === "failed")
    ) {
      options.lifecycleStatus = "active";
    }

    // Changing recurring / max_runs: recompute the lifecycle.
    if (normalizedParams.recurring !== undefined || normalizedParams.maxRuns !== undefined) {
      const nextMaxRuns =
        normalizedParams.maxRuns === undefined
          ? existing.maxRuns
          : (normalizedParams.maxRuns ?? undefined);
      // runCount is the Card's cumulative display count, including manual runs; recomputing a bounded plan from it
      // could turn a task into completed early when the user edits maxRuns after having run it manually.
      const scheduledRunCount = await this.repo.getScheduledRunCount(automationId, workspaceKey);
      if (scheduledRunCount === null) return null;
      // Consistent with markDispatched: a bounded task without an explicit max_runs is treated as one-shot (cap 1).
      const reachedMax = !nextRecurring && scheduledRunCount >= (nextMaxRuns ?? 1);
      if (reachedMax) {
        options.lifecycleStatus = "completed";
      } else if (
        existing.lifecycleStatus === "completed" ||
        existing.lifecycleStatus === "failed"
      ) {
        // Was terminal, becomes runnable again after editing -> revive as active and recompute next_run_at.
        options.lifecycleStatus = "active";
        if (options.nextRunAt === undefined) {
          options.nextRunAt = computeAutomationNextRunAt(
            {
              cronExpr: effectiveCron,
              scheduleRule: effectiveScheduleRule,
            },
            updatedAt,
          );
        }
      }
    }

    return this.repo.update(automationId, updateParams, options, workspaceKey);
  }

  async delete(automationId: string, scope?: AutomationWorkspaceScope): Promise<boolean> {
    return this.repo.delete(automationId, resolveScopeKey(scope));
  }

  /** Pause / resume. */
  async setEnabled(
    automationId: string,
    enabled: boolean,
    scope?: AutomationWorkspaceScope,
  ): Promise<void> {
    return this.repo.setEnabled(automationId, enabled, resolveScopeKey(scope));
  }

  /** Execution-turn self-pause (CronPauseSelf): only pauses active tasks in the current workspace, returns whether it took effect. */
  async pause(automationId: string, scope?: AutomationWorkspaceScope): Promise<boolean> {
    return this.repo.pause(automationId, resolveScopeKey(scope));
  }

  /** Manual rerun of a failed task: back to active, counters cleared, next time recomputed from cron. */
  async restart(automationId: string, scope?: AutomationWorkspaceScope): Promise<void> {
    const workspaceKey = resolveScopeKey(scope);
    const existing = await this.repo.get(automationId, workspaceKey);
    if (!existing) return;
    // completed is the terminal state after a bounded plan is naturally exhausted and must not be revived by a legacy UI/RPC restart;
    // only failed means a recoverable exception, where the user may manually reschedule the next run.
    if (existing.lifecycleStatus !== "failed") return;
    const nextRunAt = computeAutomationNextRunAt(existing);
    return this.repo.restart(automationId, { nextRunAt }, workspaceKey);
  }

  /** Run now: create a manual run for the current host to dispatch directly, without modifying the original cron plan. */
  async runNow(
    automationId: string,
    scope?: AutomationWorkspaceScope,
  ): Promise<{ automation: SparkAutomation; run: SparkAutomationRun } | null> {
    const workspaceKey = resolveScopeKey(scope);
    const existing = await this.repo.get(automationId, workspaceKey);
    if (!existing) return null;
    return this.repo.runNow(automationId, { now: Date.now() }, workspaceKey);
  }

  async listRuns(
    automationId: string,
    scope?: AutomationWorkspaceScope,
  ): Promise<SparkAutomationRun[]> {
    return this.repo.listRuns(automationId, resolveScopeKey(scope));
  }
  async deleteRun(runId: string, scope?: AutomationWorkspaceScope): Promise<void> {
    return this.repo.deleteRun(runId, resolveScopeKey(scope));
  }
}
