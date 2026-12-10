/* eslint-disable max-lines -- the off-peak task orchestration service centrally maintains create/cancel/pause/continue/delete,
   poll sync (offPeakTaskSync), the terminal settle outbox, and ticket-expiry wrap-up; split by responsibility after it stabilizes. */
/* off-peak task orchestration service (host domain, modeled after automationService).
   Responsibilities:
   - Create = take a ticket (persist only after POST /ticket succeeds, §4.1); 3103/3101 throw typed errors to the UI
   - State-guard orchestration of cancel/pause/continue/delete/edit (D29-3/D30-7/D30-10)
   - offPeakTaskSync: batch-poll /ticket/status only when non-terminal tasks exist (polling triggers server-side promotion, D25/D26),
     writing back schedulable/position/next_poll_at; expired and queued -> failure wrap-up, only a manual Continue may take a replacement ticket
   - Terminal settle outbox: settle on terminal state, piggyback re-reports of failures on the poll cycle, startup scan (D22/§7.7)
   - 3102 expiry: when the resident CLI requests a ticket change, wrap up as failure and stop execution; never auto-consume new quota */
import { randomUUID } from "node:crypto";
import { ZodError } from "zod";
import {
  isOffPeakTerminalStatus,
  OFF_PEAK_TICKET_EXPIRED_MARKER,
  resolveWorkspaceKey,
  type ProjectExecutionSnapshot,
  type OffPeakCodingPlanSupport,
  type OffPeakTaskCreateErrorCategory,
  type OffPeakTaskCreateFailureStage,
  type OffPeakTaskCreateResult,
  type SparkOffPeakTask,
  type SparkOffPeakTaskCreateParams,
} from "@spark/shared";
import type { ServiceLogger } from "../logger/serviceLogger.js";
import { isOffPeakBoundSessionConflict, type OffPeakTaskRepo } from "./offPeakTaskRepo.js";
import type { IOffPeakTaskService, OffPeakUpdateTaskParams } from "./offPeakTask.js";
import { OffPeakServerError, type OffPeakServerClient } from "./offPeakServerClient.js";
import type { ModelSelection, ModelSelectionValidation } from "@spark/provider";
import { OffPeakResidentExecutions } from "./offPeakResidentExecutions.js";

/** Poll lower/upper bounds and failure backoff (server next_poll_after wins; clamped to prevent hammering/starvation). */
export const OFF_PEAK_SYNC_MIN_INTERVAL_MS = 5_000;
export const OFF_PEAK_SYNC_MAX_INTERVAL_MS = 5 * 60_000;
const SYNC_FAILURE_BASE_MS = 10_000;

export interface OffPeakTaskServiceDeps {
  repo: OffPeakTaskRepo;
  prepareProjectExecution?: (projectId: string) => Promise<ProjectExecutionSnapshot>;
  client: OffPeakServerClient;
  /** Redacted result after sharing the resolver with ticket/runtime, for the renderer creation gate. */
  resolveCodingPlanSupport: () => Promise<OffPeakCodingPlanSupport>;
  /** Only return a safe hostname; return an empty string on resolution failure, never affecting the creation business result. */
  resolveTelemetryProviderName: () => Promise<string>;
  /** Resolve and validate the fixed Off-Peak Provider selection against the current full Registry. */
  resolveModelSelection: (input: {
    readonly modelId?: string;
    readonly reasoningLevel?: string;
  }) => Promise<
    | { readonly ok: true; readonly selection: ModelSelection }
    | { readonly ok: false; readonly validation: ModelSelectionValidation }
  >;
  logger: ServiceLogger;
  /** Wake the scheduler tick immediately after schedulable flips to 1 (default waits for the 20s poll). */
  requestSchedulerWake?: () => void;
  /** Abort a running task's agent loop when canceling (host-injected; best-effort). */
  stopRunningTask?: (params: {
    conversationId: string;
    workspacePath: string;
    workspaceIdentity?: string;
  }) => Promise<void>;
  /** List-change broadcast hook (UI refresh). */
  onTasksChanged?: () => void;
  /** Test-injected clock. */
  now?: () => number;
  /** Additional cleanup on disposeAll (e.g. shutting down the mock gateway). */
  onDispose?: () => void;
}

const VALID_CREATE_PERMISSION_MODES = new Set([
  "default",
  "yolo",
  "guarded",
  "plan",
  "edit",
  "acceptEdits",
  "auto",
  "dontAsk",
  "bypassPermissions",
  "autoEdit",
  "build",
]);

function isValidCreateParams(params: SparkOffPeakTaskCreateParams): boolean {
  return (
    typeof params.title === "string" &&
    params.title.trim().length > 0 &&
    typeof params.prompt === "string" &&
    params.prompt.trim().length > 0 &&
    ((typeof params.projectId === "string" && params.projectId.trim().length > 0) ||
      (typeof params.workspacePath === "string" && params.workspacePath.trim().length > 0)) &&
    typeof params.permissionMode === "string" &&
    VALID_CREATE_PERMISSION_MODES.has(params.permissionMode)
  );
}

export function classifyOffPeakCreateFailure(
  error: unknown,
  failureStage: OffPeakTaskCreateFailureStage,
): Pick<
  Extract<OffPeakTaskCreateResult, { ok: false }>,
  "failureStage" | "errorCategory" | "errorCode"
> {
  let errorCategory: OffPeakTaskCreateErrorCategory = "unknown";
  let errorCode = "";
  if (failureStage === "client_validation") {
    errorCategory = "client_validation";
  } else if (failureStage === "local_persist") {
    errorCategory = "local_persist";
  } else if (error instanceof OffPeakServerError) {
    errorCode = error.bizCode === undefined ? "" : String(error.bizCode);
    if (error.bizCode === 3101) errorCategory = "eligibility_3101";
    else if (error.bizCode === 3103) errorCategory = "quota_3103";
  } else if (error instanceof ZodError) {
    errorCategory = "invalid_response";
  } else {
    // credential/RPC/fetch/abort inside the ticket client can all throw across layers as plain Errors;
    // they still belong to ticket_request, and neither raw-message guessing nor server-response leakage is allowed.
    errorCategory = "network";
  }
  return { failureStage, errorCategory, errorCode };
}

const OFF_PEAK_SESSION_BOUND_FAILURE = {
  failureStage: "client_validation",
  errorCategory: "client_validation",
  errorCode: "session_bound",
} as const;

export class OffPeakTaskService implements IOffPeakTaskService {
  readonly residentExecutions: OffPeakResidentExecutions;
  private readonly retakes = new Map<string, Promise<void>>();
  private readonly releasedTicketOutbox = new Set<string>();
  private syncTimer: ReturnType<typeof setTimeout> | null = null;
  private syncRunning = false;
  private syncStopped = true;
  private consecutiveSyncFailures = 0;

  constructor(private readonly deps: OffPeakTaskServiceDeps) {
    this.residentExecutions = new OffPeakResidentExecutions({
      renew: (taskId, current) => this.handleTicketExpiredDuringRun(taskId, current),
      takeover: async (taskId) => {
        await this.deps.repo.markRunning(taskId, { startedAt: this.now() });
        await this.deps.repo.updateSchedulingSnapshot(taskId, {
          schedulable: false,
          queuePosition: null,
          now: this.now(),
        });
        this.emitChanged();
      },
      release: (ticketId) => this.releaseExecutionTicket(ticketId),
    });
  }

  /** Releasing a ticket does not change the task terminal state; failures piggyback on the existing sync retry, adding no timer or persisted credential. */
  private async releaseExecutionTicket(ticketId: string): Promise<void> {
    this.releasedTicketOutbox.add(ticketId);
    try {
      await this.deps.client.settle(ticketId);
      this.releasedTicketOutbox.delete(ticketId);
    } catch (error) {
      if (error instanceof OffPeakServerError && error.httpStatus < 500)
        this.releasedTicketOutbox.delete(ticketId);
      else
        this.deps.logger.warn(
          `off-peak execution ticket release failed ticket=${ticketId}:`,
          error,
        );
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private emitChanged(): void {
    try {
      this.deps.onTasksChanged?.();
    } catch (error) {
      this.deps.logger.warn("The off-peak onTasksChanged callback failed:", error);
    }
  }

  // ---- Management operations ----

  async getCodingPlanSupport(): Promise<OffPeakCodingPlanSupport> {
    return this.deps.resolveCodingPlanSupport();
  }

  /** Narrow check before Host dispatch; final execution is still re-validated by the target Agent ModelFactory. */
  async validateDispatchModelSelection(selection: ModelSelection): Promise<boolean> {
    const resolved = await this.deps.resolveModelSelection({
      modelId: selection.modelId,
      ...(selection.options?.reasoningLevel
        ? { reasoningLevel: selection.options.reasoningLevel }
        : {}),
    });
    return (
      resolved.ok &&
      resolved.selection.providerId === selection.providerId &&
      resolved.selection.modelId === selection.modelId
    );
  }

  async getTakeNumberAvailability() {
    return this.deps.client.getTakeNumberAvailability();
  }

  /** Create = take a ticket (persist only on success); failure returns only a stable classification, never a raw error across RPC. */
  async createTask(params: SparkOffPeakTaskCreateParams): Promise<OffPeakTaskCreateResult> {
    let providerName = "";
    try {
      providerName = await this.deps.resolveTelemetryProviderName();
    } catch {
      // provider_name is only a telemetry dimension; resolution failure must not change creation, toast, or task execution.
    }
    if (!isValidCreateParams(params)) {
      return {
        ok: false,
        ...classifyOffPeakCreateFailure(undefined, "client_validation"),
        providerName,
      };
    }
    const selection = await this.deps.resolveModelSelection({
      modelId: params.modelSelection.modelId,
      ...(params.modelSelection.options?.reasoningLevel
        ? { reasoningLevel: params.modelSelection.options.reasoningLevel }
        : {}),
    });
    if (!selection.ok) {
      return {
        ok: false,
        ...classifyOffPeakCreateFailure(undefined, "client_validation"),
        providerName,
      };
    }
    let execution: ProjectExecutionSnapshot | undefined;
    if (params.projectId) {
      try {
        if (params.boundSessionId || !this.deps.prepareProjectExecution)
          throw new Error("project.creation-unavailable");
        execution = await this.deps.prepareProjectExecution(params.projectId);
      } catch (error) {
        return {
          ok: false,
          ...classifyOffPeakCreateFailure(error, "client_validation"),
          providerName,
        };
      }
    }
    const normalizedParams: SparkOffPeakTaskCreateParams = {
      ...params,
      ...execution,
      modelSelection: selection.selection,
    };
    // Refuse when the bound session already has a non-terminal task, before ticket-taking to avoid wasting quota;
    // a concurrent party that slips through the preflight is rejected at INSERT by idx_off_peak_bound_active (see the local_persist branch below).
    if (
      params.boundSessionId &&
      (await this.deps.repo.hasActiveBoundTask(
        resolveWorkspaceKey({
          workspacePath: params.workspacePath,
          workspaceIdentity: params.workspaceIdentity,
        }),
        params.boundSessionId,
      ))
    ) {
      return { ok: false, ...OFF_PEAK_SESSION_BOUND_FAILURE, providerName };
    }
    const offPeakTaskId = `offpeak-${randomUUID()}`;
    let ticket;
    try {
      ticket = await this.deps.client.takeTicket(offPeakTaskId);
    } catch (error) {
      return {
        ok: false,
        ...classifyOffPeakCreateFailure(error, "ticket_request"),
        providerName,
      };
    }
    let created: SparkOffPeakTask;
    try {
      created = await this.deps.repo.create(normalizedParams, {
        offPeakTaskId,
        serverTicketId: ticket.ticketId,
        registeredAt: ticket.registeredAt,
        ...(ticket.position !== undefined ? { queuePosition: ticket.position } : {}),
        // When the ticket is ready immediately (promoted directly at off-peak idle), dispatch right after creation
        schedulable: ticket.state === "ready",
      });
      if (ticket.nextPollAfterMs !== undefined) {
        await this.deps.repo.updateSchedulingSnapshot(created.offPeakTaskId, {
          nextPollAt: this.now() + ticket.nextPollAfterMs,
        });
      }
    } catch (error) {
      if (isOffPeakBoundSessionConflict(error)) {
        // A taken ticket is voided with the task, and the server reclaims it on expiry; no release interface is added for this.
        return { ok: false, ...OFF_PEAK_SESSION_BOUND_FAILURE, providerName };
      }
      return {
        ok: false,
        ...classifyOffPeakCreateFailure(error, "local_persist"),
        providerName,
      };
    }
    this.deps.logger.info(
      `off-peak task created id=${offPeakTaskId} ticket=${ticket.ticketId} state=${ticket.state}`,
    );
    this.emitChanged();
    this.ensureSyncScheduled(0);
    if (ticket.state === "ready") {
      try {
        this.deps.requestSchedulerWake?.();
      } catch (error) {
        this.deps.logger.warn("off-peak scheduler wake failed after create:", error);
      }
    }
    return {
      ok: true,
      task: created,
      ticketInitialState: ticket.state,
      ...(ticket.position !== undefined ? { queuePosition: ticket.position } : {}),
      providerName,
    };
  }

  /**
   * Cancel (any non-terminal state): land the terminal state first, then stop the loop. The order guarantees the loop's late stopped write-back
   * is dropped by the terminal guard and cannot overwrite cancelled (idempotent).
   */
  async cancelTask(offPeakTaskId: string): Promise<SparkOffPeakTask | null> {
    const existing = await this.deps.repo.get(offPeakTaskId);
    if (!existing || isOffPeakTerminalStatus(existing.status)) return existing;
    const cancelled = await this.deps.repo.markTerminal(offPeakTaskId, {
      status: "cancelled",
      endedAt: this.now(),
    });
    if (!cancelled) return this.deps.repo.get(offPeakTaskId);
    if (this.residentExecutions.has(offPeakTaskId)) {
      try {
        await this.residentExecutions.cancel(offPeakTaskId);
      } catch (error) {
        this.deps.logger.warn(`off-peak lifecycle cancel failed task=${offPeakTaskId}:`, error);
      }
    } else if (
      existing.status === "running" &&
      existing.conversationId &&
      this.deps.stopRunningTask
    ) {
      try {
        await this.deps.stopRunningTask({
          conversationId: existing.conversationId,
          workspacePath: existing.workspacePath,
          ...(existing.workspaceIdentity ? { workspaceIdentity: existing.workspaceIdentity } : {}),
        });
      } catch (error) {
        this.deps.logger.warn(`off-peak cancel stop loop failed task=${offPeakTaskId}:`, error);
      }
    }
    this.emitChanged();
    void this.settleOne(cancelled);
    return cancelled;
  }

  /** Pause: stop local dispatch; the ticket stays queued on the server. */
  async pauseTask(offPeakTaskId: string): Promise<SparkOffPeakTask | null> {
    const paused = await this.deps.repo.setPaused(offPeakTaskId, true, {
      now: this.now(),
    });
    if (paused) this.emitChanged();
    return paused;
  }

  /**
   * Continue: ticket alive = resume dispatch (zero cost); ticket dead (expired/not_found/no ticket) = manually
   * re-take a ticket now and rejoin the queue tail (quota consumption must be triggered by an explicit user action).
   */
  async continueTask(offPeakTaskId: string): Promise<SparkOffPeakTask | null> {
    const resumed = await this.deps.repo.setPaused(offPeakTaskId, false, {
      now: this.now(),
    });
    if (!resumed) return null;
    let ticketAlive = false;
    if (resumed.serverTicketId) {
      try {
        const status = await this.deps.client.batchStatus([resumed.serverTicketId]);
        // Must match by ticketId, never take tickets[0]: batch response order/content is not guaranteed to match the request.
        const entry = status.tickets.find((t) => t.ticketId === resumed.serverTicketId);
        ticketAlive =
          entry !== undefined && entry.state !== "expired" && entry.state !== "not_found";
        if (entry && ticketAlive) {
          await this.deps.repo.updateSchedulingSnapshot(offPeakTaskId, {
            schedulable: entry.state === "ready",
            queuePosition: entry.position ?? null,
            now: this.now(),
          });
        }
      } catch (error) {
        // A status-query failure is treated as ticket-alive and left to polling; do not waste a ticket-taking quota on Continue.
        this.deps.logger.warn(
          `off-peak continue status check failed task=${offPeakTaskId}:`,
          error,
        );
        ticketAlive = true;
      }
    }
    if (!ticketAlive) {
      await this.retakeTicket(offPeakTaskId);
    }
    this.emitChanged();
    this.ensureSyncScheduled(0);
    return this.deps.repo.get(offPeakTaskId);
  }

  /** Delete: non-terminal is canceled first (stop loop + settle), then the row is deleted; terminal is deleted directly. */
  async deleteTask(offPeakTaskId: string): Promise<void> {
    const existing = await this.deps.repo.get(offPeakTaskId);
    if (!existing) return;
    if (!isOffPeakTerminalStatus(existing.status)) {
      await this.cancelTask(offPeakTaskId);
    }
    await this.deps.repo.delete(offPeakTaskId);
    this.emitChanged();
  }

  /** Delete history: only writes the local visibility marker; the task and session are kept. */
  async deleteHistory(offPeakTaskId: string): Promise<SparkOffPeakTask | null> {
    const updated = await this.deps.repo.markHistoryDeleted(offPeakTaskId, {
      now: this.now(),
    });
    if (updated) this.emitChanged();
    return updated;
  }

  /** Edit (all fields editable in queued/paused; the ticket only locks the queue identity, prompt is read at dispatch time). */
  async updateTask(
    offPeakTaskId: string,
    params: OffPeakUpdateTaskParams,
  ): Promise<SparkOffPeakTask | null> {
    const existing = await this.deps.repo.get(offPeakTaskId);
    if (!existing) return null;
    if (existing.status !== "queued" && existing.status !== "paused") {
      // Editing locks from running on (cancel only); terminal is read-only.
      return null;
    }
    // An off-peak task must save an explicit model resolvable by the current Registry; clearing the model must not degrade into
    // "take the first one later", otherwise the selection seen at edit time and the model actually dispatched drift apart.
    if (params.modelSelection === null) return null;
    const candidate = params.modelSelection ?? existing.modelSelection;
    if (!candidate) return null;
    const selection = await this.deps.resolveModelSelection({
      modelId: candidate.modelId,
      ...(candidate.options?.reasoningLevel
        ? { reasoningLevel: candidate.options.reasoningLevel }
        : {}),
    });
    if (!selection.ok) return null;
    const normalizedParams: OffPeakUpdateTaskParams = {
      ...params,
      modelSelection: selection.selection,
    };
    const updated = await this.deps.repo.updateEditableFields(offPeakTaskId, normalizedParams, {
      now: this.now(),
    });
    if (updated) this.emitChanged();
    return updated;
  }

  async list(): Promise<SparkOffPeakTask[]> {
    return this.projectModelSelectionIssues(await this.deps.repo.list());
  }

  async get(offPeakTaskId: string): Promise<SparkOffPeakTask | null> {
    const task = await this.deps.repo.get(offPeakTaskId);
    if (!task) return null;
    return (await this.projectModelSelectionIssues([task]))[0] ?? null;
  }

  /**
   * Only derives diagnostics of the current config, never writes the database; legacy fields are handled only by migration.
   */
  private async projectModelSelectionIssues(
    tasks: readonly SparkOffPeakTask[],
  ): Promise<SparkOffPeakTask[]> {
    const repaired: SparkOffPeakTask[] = [];
    for (const task of tasks) {
      if (task.modelSelection) {
        // Writing NULL for account-unavailable at read time would permanently lose the original selection and induce legacy-field rebinding.
        // The new structure only derives diagnostics and writes neither the task nor the Ticket; terminal states no longer use the model, so no re-check is needed.
        const usable =
          isOffPeakTerminalStatus(task.status) ||
          (await this.validateDispatchModelSelection(task.modelSelection));
        repaired.push(
          usable
            ? task
            : {
                ...task,
                schedulable: false,
                modelSelectionIssue: {
                  code: "repair-required",
                  legacyModelId: task.modelSelection.modelId,
                  legacyReasoningLevel: task.modelSelection.options?.reasoningLevel,
                },
              },
        );
        continue;
      }
      // When the database migration cannot determine the legacy Provider, keep it missing; reads do not back-migrate or rebind the Ticket.
      repaired.push({ ...task, schedulable: false });
    }
    return repaired;
  }

  // ---- Ticket expiry: end this attempt, do not auto-consume new quota ----

  async handleTicketExpiredDuringRun(
    offPeakTaskId: string,
    current = this.residentExecutions.retakeGuard(offPeakTaskId),
    snapshot?: SparkOffPeakTask,
  ): Promise<void> {
    const task = snapshot ?? (await this.deps.repo.get(offPeakTaskId));
    if (!current() || !task || (task.status !== "running" && task.status !== "queued")) return;
    // 3102 mixed queue-expiry with runtime exhaustion; auto-replacing the ticket would silently consume the next quota, so uniformly fail and let the user retry.
    const failed = await this.deps.repo.markTerminal(offPeakTaskId, {
      status: "failed",
      failureReason: OFF_PEAK_TICKET_EXPIRED_MARKER,
      endedAt: this.now(),
      expectedTask: task,
    });
    if (!failed) return;
    try {
      // Land the terminal state first, so a late result after the CLI stops cannot overwrite the failure; a user execution already taken over must not be stopped by an old expiry event.
      if (current() && task.status === "running") {
        if (this.residentExecutions.has(offPeakTaskId)) {
          await this.residentExecutions.cancel(offPeakTaskId);
        } else if (task.conversationId && this.deps.stopRunningTask) {
          await this.deps.stopRunningTask({
            conversationId: task.conversationId,
            workspacePath: task.workspacePath,
            ...(task.workspaceIdentity ? { workspaceIdentity: task.workspaceIdentity } : {}),
          });
        }
      }
    } catch (error) {
      this.deps.logger.warn(`off-peak expired execution stop failed task=${offPeakTaskId}:`, error);
    }
    this.deps.logger.info(
      `off-peak ticket expired; automatic retake disabled task=${offPeakTaskId}`,
    );
    this.emitChanged();
    await this.settleOne(failed);
  }

  /** Replacement tickets only by manual user Continue; after failure the sync cycle must not auto-retry ticket-taking. */
  private async retakeTicket(offPeakTaskId: string): Promise<void> {
    const existing = this.retakes.get(offPeakTaskId);
    if (existing) return existing;
    const current = this.residentExecutions.retakeGuard(offPeakTaskId);
    if (!current()) return;
    const pending = this.runRetakeTicket(offPeakTaskId, current).finally(() => {
      this.retakes.delete(offPeakTaskId);
    });
    this.retakes.set(offPeakTaskId, pending);
    return pending;
  }

  private async runRetakeTicket(offPeakTaskId: string, current: () => boolean): Promise<void> {
    try {
      const ticket = await this.deps.client.takeTicket(offPeakTaskId);
      const task = await this.deps.repo.get(offPeakTaskId);
      if (!current() || !task || isOffPeakTerminalStatus(task.status)) {
        await this.releaseExecutionTicket(ticket.ticketId);
        return;
      }
      await this.deps.repo.updateSchedulingSnapshot(offPeakTaskId, {
        serverTicketId: ticket.ticketId,
        registeredAt: ticket.registeredAt,
        schedulable: ticket.state === "ready",
        queuePosition: ticket.position ?? null,
        ...(ticket.nextPollAfterMs !== undefined
          ? { nextPollAt: this.now() + ticket.nextPollAfterMs }
          : {}),
        now: this.now(),
      });
      if (!current()) {
        await this.releaseExecutionTicket(ticket.ticketId);
        if (this.residentExecutions.isUserOwned(offPeakTaskId)) {
          await this.deps.repo.markRunning(offPeakTaskId, { startedAt: this.now() });
          await this.deps.repo.updateSchedulingSnapshot(offPeakTaskId, {
            serverTicketId: task.serverTicketId,
            schedulable: false,
            now: this.now(),
          });
        }
        return;
      }
      if (ticket.state === "ready") this.deps.requestSchedulerWake?.();
      this.deps.logger.info(
        `off-peak re-take ticket task=${offPeakTaskId} ticket=${ticket.ticketId} state=${ticket.state}`,
      );
    } catch (error) {
      // A failed manual replacement keeps the original ticket; the next sync only wraps up dead tickets and does not auto-apply for more quota.
      this.deps.logger.warn(`off-peak re-take ticket failed task=${offPeakTaskId}:`, error);
    }
  }

  // ---- offPeakTaskSync: batch polling + promotion write-back + settle outbox ----

  startSync(): void {
    if (!this.syncStopped) return;
    this.syncStopped = false;
    // Scan once for unsettled terminal states at startup (host startup scan).
    this.ensureSyncScheduled(0);
  }

  stopSync(): void {
    this.syncStopped = true;
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
  }

  /** disposeServiceResources hook: unified reclamation at host exit (stop polling + additional cleanup). */
  disposeAll(): void {
    this.residentExecutions.dispose();
    this.stopSync();
    try {
      this.deps.onDispose?.();
    } catch (error) {
      this.deps.logger.warn("The off-peak onDispose cleanup failed:", error);
    }
  }

  private ensureSyncScheduled(delayMs: number): void {
    if (this.syncStopped) return;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      void this.runSyncCycle();
    }, delayMs);
    // The Node timer does not block process exit (the host lifecycle is managed externally).
    this.syncTimer.unref?.();
  }

  /** A single sync cycle; explicit calls (tests/startup scan) are unaffected by stopSync, only the auto-reschedule loop is controlled. */
  async runSyncCycle(): Promise<void> {
    if (this.syncRunning) return;
    this.syncRunning = true;
    let nextDelay = OFF_PEAK_SYNC_MAX_INTERVAL_MS;
    try {
      // 1) Settle-outbox piggyback re-report (no new timer).
      await this.flushSettleOutbox();
      for (const ticketId of this.releasedTicketOutbox) await this.releaseExecutionTicket(ticketId);
      try {
        await this.residentExecutions.retryPendingTickets();
      } catch (error) {
        // A failed handoff confirmation keeps the original ticket and continues at the next sync cycle; it must not block other tasks' polling and ticket release.
        this.deps.logger.warn("off-peak ticket confirmation pending:", error);
      }
      // 2) Poll only when non-terminal tasks exist.
      const nonTerminal = await this.projectModelSelectionIssues(
        await this.deps.repo.listNonTerminal(),
      );
      const withTickets = nonTerminal.filter(
        (task) => task.serverTicketId && !this.residentExecutions.isUserOwned(task.offPeakTaskId),
      );
      // A legacy ticket-less task must not be silently re-ticketed by polling; end this attempt and wait for the user to retry.
      for (const task of nonTerminal) {
        if (!task.serverTicketId && task.status === "queued") {
          await this.handleTicketExpiredDuringRun(task.offPeakTaskId, undefined, task);
        }
      }
      if (withTickets.length === 0 && nonTerminal.length === 0) {
        // No tasks: no more auto-rescheduling, wait for the next create/continue trigger.
        this.consecutiveSyncFailures = 0;
        return;
      }
      if (withTickets.length > 0) {
        const status = await this.deps.client.batchStatus(
          withTickets.map((task) => task.serverTicketId!),
        );
        let anyBecameSchedulable = false;
        for (const task of withTickets) {
          const entry = status.tickets.find((t) => t.ticketId === task.serverTicketId);
          if (!entry) continue;
          anyBecameSchedulable =
            (await this.applyTicketStatus(task, entry.state, entry.position)) ||
            anyBecameSchedulable;
        }
        if (anyBecameSchedulable) this.deps.requestSchedulerWake?.();
        if (status.nextPollAfterMs !== undefined) {
          nextDelay = status.nextPollAfterMs;
        } else {
          nextDelay = OFF_PEAK_SYNC_MIN_INTERVAL_MS;
        }
        this.emitChanged();
      } else {
        nextDelay = OFF_PEAK_SYNC_MIN_INTERVAL_MS;
      }
      this.consecutiveSyncFailures = 0;
    } catch (error) {
      // Poll failure backoff retry: no dispatching during it, running tasks are unaffected.
      this.consecutiveSyncFailures += 1;
      nextDelay = Math.min(
        SYNC_FAILURE_BASE_MS * 2 ** Math.max(0, this.consecutiveSyncFailures - 1),
        OFF_PEAK_SYNC_MAX_INTERVAL_MS,
      );
      this.deps.logger.warn(
        `off-peak sync cycle failed (attempt ${this.consecutiveSyncFailures}):`,
        error,
      );
    } finally {
      this.syncRunning = false;
      const clamped = Math.min(
        Math.max(nextDelay, OFF_PEAK_SYNC_MIN_INTERVAL_MS),
        OFF_PEAK_SYNC_MAX_INTERVAL_MS,
      );
      this.ensureSyncScheduled(clamped);
    }
  }

  /** Single-ticket state mapping (two axes): returns whether it flipped to dispatchable. */
  private async applyTicketStatus(
    task: SparkOffPeakTask,
    state: string,
    position: number | undefined,
  ): Promise<boolean> {
    const now = this.now();
    switch (state) {
      case "ready": {
        const became = task.schedulable !== true && task.status === "queued";
        await this.deps.repo.updateSchedulingSnapshot(task.offPeakTaskId, {
          schedulable: true,
          queuePosition: position ?? null,
          nextPollAt: now + OFF_PEAK_SYNC_MIN_INTERVAL_MS,
          now,
        });
        return became;
      }
      case "queued":
        await this.deps.repo.updateSchedulingSnapshot(task.offPeakTaskId, {
          schedulable: false,
          queuePosition: position ?? null,
          now,
        });
        return false;
      case "active":
        // The client loop is running (or dispatch in flight); the snapshot does not move the state machine, only clears the position display.
        await this.deps.repo.updateSchedulingSnapshot(task.offPeakTaskId, {
          queuePosition: null,
          now,
        });
        return false;
      case "expired": {
        // paused keeps the manual Continue; running is wrapped up by the CLI's ticket_needed, avoiding interrupting an in-flight response based on polling alone.
        if (task.status === "queued") {
          await this.handleTicketExpiredDuringRun(task.offPeakTaskId, undefined, task);
        }
        return false;
      }
      case "settled":
      case "not_found":
      default:
        return false;
    }
  }

  /** Re-report of terminal unsettled tasks (idempotent; harmless even if it always fails: the server-side silent timeout reclamation is the fallback). */
  private async flushSettleOutbox(): Promise<void> {
    const unsettled = await this.deps.repo.listUnsettledTerminal();
    for (const task of unsettled) {
      await this.settleOne(task);
    }
  }

  private async settleOne(task: SparkOffPeakTask): Promise<void> {
    if (!task.serverTicketId) {
      // No ticket (mock-first / ticket-taking never succeeded): nothing to settle, mark directly so the outbox does not stall forever.
      await this.deps.repo.markSettled(task.offPeakTaskId, this.now());
      return;
    }
    try {
      await this.deps.client.settle(task.serverTicketId);
      await this.deps.repo.markSettled(task.offPeakTaskId, this.now());
    } catch (error) {
      if (error instanceof OffPeakServerError && error.httpStatus < 500) {
        // 4xx (unknown ticket etc.) is treated as an idempotent ack: the server no longer has this ticket to release.
        await this.deps.repo.markSettled(task.offPeakTaskId, this.now());
        return;
      }
      // Network/5xx: keep unsettled, piggyback the re-report on the next cycle (no new timer).
      this.deps.logger.warn(`off-peak settle failed ticket=${task.serverTicketId}:`, error);
    }
  }
}
