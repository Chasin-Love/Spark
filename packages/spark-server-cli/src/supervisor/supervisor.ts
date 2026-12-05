import type { SourceServerRunningTask } from "@spark/shared";
/* oxlint-disable eslint(max-lines) -- Supervisor centrally maintains the lifecycle, Core generations and the update rollback state machine; startup-recovery lock-boundary fixes must not break up its atomic flow. */

import { type ChildProcess } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createServiceLogger } from "@spark/services/node";
import { SOURCE_SERVER_UPDATE_RUNNING_TASKS_ERROR_CODE } from "@spark/shared";
import {
  CORE_HEARTBEAT_INTERVAL_MS,
  CORE_KILL_TIMEOUT_MS,
  CORE_READY_TIMEOUT_MS,
  CORE_STOP_GRACE_TIMEOUT_MS,
  CORE_UNRESPONSIVE_HEARTBEAT_PERIODS,
  coreMessageSchema,
  SERVER_CLI_PROTOCOL_VERSION,
  type ControlRequest,
  type LifecycleState,
  type ReleaseManifest,
  type RuntimeIdentity,
  type ServerStatus,
} from "../contracts.js";
import { createControlServer, type ControlHandler } from "../ipc/controlServer.js";
import { ControlRequestError } from "../ipc/controlError.js";
import { DataRootLock, type DataRootLockLoss } from "../runtime/lock.js";
import { resolveServerLayout, type ServerLayout } from "../runtime/paths.js";
import { ReleaseManager } from "../runtime/releaseManager.js";
import { createStatusPersister } from "../runtime/statusSnapshot.js";
import { recoverSupervisorStartup } from "../runtime/startupRecovery.js";
import { waitForUpdateReady } from "../runtime/updateReadiness.js";
import { createRollbackFailure, updateErrorMessage } from "../runtime/updateErrors.js";
import { CrashBudget } from "./crashBudget.js";

// lifecycle events use info/warn/error by operations-troubleshooting criteria (operators must see them in logs when things go wrong);
// high-frequency heartbeat/task-activity detail goes to debug, keeping production logs from bloating.
const log = createServiceLogger("server-supervisor");

export interface CoreLauncher {
  launch(generation: number, release?: ReleaseManifest | null): ChildProcess;
}

export interface SupervisorOptions {
  layout?: ServerLayout;
  launcher: CoreLauncher;
  version: string;
  /** the immutable release the current Supervisor bundle belongs to; the dev-mode entry may lack it. */
  supervisorReleaseId?: string;
  serviceRegistered?: boolean;
  /** tests and diagnostics may shorten the ready wait; production defaults to CORE_READY_TIMEOUT_MS. */
  coreReadyTimeoutMs?: number;
  /** tests may shorten Core's graceful-exit and post-force-kill terminal waits; production defaults to the stop budgets in contracts. */
  coreStopGraceTimeoutMs?: number;
  coreKillTimeoutMs?: number;
  now?: () => number;
  onStopped?: () => void;
  /**
 * the data-root lock at the path no longer belongs to this instance; Core has stopped, and the caller ends the process per the reason:
 * missing exits non-zero so the service manager spawns a new owner; taken exits 0 because the new owner is already running.
   */
  onServerRootLost?: (loss: DataRootLockLoss) => void;
}

// the control `restart` that restarted only Core has been removed (R2 §8.1): whole-process-tree restarts are coordinated by the initiating CLI.
type LifecycleOperationKind = "stop" | "update" | "uninstall";

export class Supervisor {
  private readonly layout: ServerLayout;
  private readonly lock: DataRootLock;
  private readonly crashBudget: CrashBudget;
  private readonly releaseManager: ReleaseManager;
  private core: ChildProcess | undefined;
  private control: Awaited<ReturnType<typeof createControlServer>> | undefined;
  private state: LifecycleState = "stopped";
  private generation = 0;
  private host: string | null = null;
  private port: number | null = null;
  private startedAt: number | null = null;
  private runningTaskCount = 0;
  private runningTasks: SourceServerRunningTask[] | undefined;
  private lastExitReason: string | null = null;
  private readonly persistStatusSnapshot: () => Promise<void>;
  private lifecycleOperation:
    | { kind: LifecycleOperationKind; promise: Promise<unknown> }
    | undefined;
  private activeRelease: ReleaseManifest | null = null;
  private coreVersion: string | undefined;
  private coreReleaseId: string | undefined;
  /**
 * summary of the current Core's fatal cause: a fatal sent by Core, or unresponsiveness judged by Supervisor; cleared with the Core scope
 * and spliced into lastExitReason when Core exits.
   */
  private coreFatalMessage: string | undefined;
  /** how many consecutive heartbeat periods the current ready Core has gone without any IPC message; cleared with the Core scope. */
  private coreSilentPeriods = 0;
  private coreLivenessTimer: NodeJS.Timeout | undefined;
  private serverRootLost = false;

  public constructor(private readonly options: SupervisorOptions) {
    this.layout = options.layout ?? resolveServerLayout();
    this.lock = new DataRootLock(this.layout.lockFile);
    this.crashBudget = new CrashBudget({ now: options.now });
    this.releaseManager = new ReleaseManager(this.layout);
    this.persistStatusSnapshot = createStatusPersister(
      this.layout.statusFile,
      () => this.status(),
      (error) => log.warn("failed to persist status snapshot", error),
      () => this.ownsServerRoot(),
    );
  }

  private async ownsServerRoot(): Promise<boolean> {
    // Bug cause (ZCT-2112854001415753728): when the server root was deleted or replaced while the daemon ran, this instance's lock, control socket
    // and Core-written ingress-token all vanished with the old directory, yet Supervisor still wrote ready with the old port into the new root's status.json by path.
    // both probe and serve --daemon treated that snapshot as the new root's daemon and then failed reading the token; the OS service's unit stayed active,
    // so start never spawned a new instance, and every reconnect hit the same wall.
    // fix: before writing the snapshot, confirm the lock at the path is still ours; if not, write nothing, stop Core and end the process, letting the service manager or the next
    // serve --daemon spawn the real owner.
    if (this.serverRootLost) return false;
    const loss = await this.lock.readLoss();
    if (!loss) return true;
    this.serverRootLost = true;
    void this.stepDownAfterServerRootLost(loss);
    return false;
  }

  private async stepDownAfterServerRootLost(loss: DataRootLockLoss): Promise<void> {
    log.error("data-root lock is gone or owned by another instance; stopping this supervisor", {
      serverRoot: this.layout.serverRoot,
      loss,
    });
    // not via stopInternal: control.close() and lock release clean by path, and the socket and lock at the path may already belong to a new owner.
    await this.stopCore("server root lost").catch((error: unknown) => {
      log.error("failed to stop server core after server root was lost", error);
    });
    this.options.onServerRootLost?.(loss);
  }

  public async start(): Promise<ServerStatus> {
    if (this.state === "ready" || this.state === "starting") return this.status();
    await this.releaseManager.ensure();
    await this.lock.acquire();
    try {
      // startup recovery rewrites current.json and deletes update-transaction.json, so the
      // data-root single-instance lock must be taken first; otherwise a live Supervisor's apply-update would race a second starter,
      // leaving memory running the new release while the on-disk current pointer rolls back to the old release.
      await recoverSupervisorStartup(
        this.releaseManager,
        this.layout.uninstalledFile,
        this.layout.serverRoot,
        async (error) => {
          this.state = "stop-failed";
          this.lastExitReason = `update rollback recovery failed: ${updateErrorMessage(error)}`;
          await this.persistStatusSnapshot();
        },
      );
      // recovery may already have restored the current pointer; it must be read after recovery, avoiding starting a rolled-back candidate.
      this.activeRelease = await this.releaseManager.readCurrentForExecution();
      await mkdir(this.layout.runDir, { recursive: true, mode: 0o700 });
      const handler: ControlHandler = (request) => this.handleControl(request);
      this.control = await createControlServer(this.layout.controlEndpoint, handler);
      this.state = "starting";
      log.info("supervisor started", {
        serverRoot: this.layout.serverRoot,
        version: this.options.version,
      });
      this.launchCore();
      await this.persistStatusSnapshot();
      return this.status();
    } catch (error) {
      // releasing the lock only on recovery failure is not enough: if mkdir, control server, Core startup or
      // the initial state persistence fails, the lock (and possibly a started Core) would be left behind, and a retry by the same Supervisor would
      // identify itself as another instance. The startup critical section must release the lock only after confirming Core/control are settled.
      const recoveryFailed = this.state === "stop-failed";
      let coreStopped = this.core === undefined;
      if (this.core) {
        try {
          await this.stopCore("startup-failed");
          coreStopped = true;
        } catch (stopError) {
          log.error("failed to stop Core after supervisor startup failure", stopError);
        }
      }

      let controlClosed = this.control === undefined;
      if (this.control) {
        try {
          await this.control.close();
          this.control = undefined;
          controlClosed = true;
        } catch (closeError) {
          log.error("failed to close control server after supervisor startup failure", closeError);
        }
      }

      if (coreStopped && controlClosed) {
        // the recovery failure itself already wrote stop-failed; even with no Core/control to settle, keep that
        // state so status keeps exposing the transaction pending manual handling, while releasing the lock lets the same instance retry later.
        this.state = recoveryFailed ? "stop-failed" : "stopped";
        await this.persistStatusSnapshot().catch((snapshotError) => {
          log.warn(
            "failed to persist stopped state after supervisor startup failure",
            snapshotError,
          );
        });
        await this.lock.release();
      } else {
        this.state = "stop-failed";
        await this.persistStatusSnapshot().catch((snapshotError) => {
          log.warn(
            "failed to persist stop-failed state after supervisor startup failure",
            snapshotError,
          );
        });
      }
      throw error;
    }
  }

  public async stop(reason = "requested"): Promise<ServerStatus> {
    return await this.runLifecycleOperation("stop", () => this.stopInternal(reason));
  }

  private async stopInternal(reason: string): Promise<ServerStatus> {
    if (!this.core) {
      this.state = "stopped";
      await this.persistStatusSnapshot();
      await this.control?.close();
      this.control = undefined;
      await this.lock.release();
      this.options.onStopped?.();
      return this.status();
    }
    await this.stopCore(reason);
    this.state = "stopped";
    await this.persistStatusSnapshot();
    await this.control?.close();
    this.control = undefined;
    await this.lock.release();
    log.info("supervisor stopped", { reason });
    this.options.onStopped?.();
    return this.status();
  }

  private async stopCore(reason: string): Promise<void> {
    if (!this.core) return;
    this.state = "stopping";
    this.lastExitReason = reason;
    log.info("stopping server core", { reason, pid: this.core.pid });
    const core = this.core;
    try {
      await new Promise<void>((resolve, reject) => {
        // after sending SIGKILL, do not return unconditionally after at most two seconds: without observing the child's terminal state,
        // the data-root lock would still be released and a second Core could then start. Only exit/close proves the process
        // has settled; no terminal state after a force-kill must fail, keeping the Core reference and the lock.
        let killTimer: NodeJS.Timeout | undefined;
        let settled = false;
        const cleanup = (): void => {
          clearTimeout(graceTimer);
          if (killTimer) clearTimeout(killTimer);
          core.off("exit", finish);
          core.off("close", finish);
          core.off("error", handleError);
        };
        const finish = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };
        const fail = (): void => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(
            new Error(`Server Core pid ${core.pid ?? "unknown"} did not terminate after SIGKILL`),
          );
        };
        const handleError = (error: Error): void => {
          log.warn("server core emitted an error while stopping; awaiting exit or close", error);
        };
        const forceKill = (): void => {
          log.warn("server core did not exit within grace period, sending SIGKILL", {
            pid: core.pid,
          });
          core.kill("SIGKILL");
          if (!settled) {
            killTimer = setTimeout(fail, this.options.coreKillTimeoutMs ?? CORE_KILL_TIMEOUT_MS);
          }
        };
        const graceTimer = setTimeout(() => {
          forceKill();
        }, this.options.coreStopGraceTimeoutMs ?? CORE_STOP_GRACE_TIMEOUT_MS);
        core.once("exit", finish);
        core.once("close", finish);
        core.once("error", handleError);
        try {
          core.send({ command: "shutdown" });
        } catch {
          // IPC closed does not mean the OS process has exited; after a direct force-kill, still wait for the exit/close terminal state.
          clearTimeout(graceTimer);
          forceKill();
        }
      });
    } catch (error) {
      if (this.core === core) {
        this.state = "stop-failed";
        this.lastExitReason = error instanceof Error ? error.message : String(error);
        await this.persistStatusSnapshot();
      }
      throw error;
    }
    if (this.core === core) {
      this.core = undefined;
      this.clearCoreScopedStatus();
    }
  }

  private async applyUpdate(force: boolean): Promise<unknown> {
    const pending = await this.releaseManager.readPending();
    if (!pending) throw new Error("No pending release is prepared");
    if (this.runningTaskCount > 0 && !force) {
      throw new ControlRequestError(
        SOURCE_SERVER_UPDATE_RUNNING_TASKS_ERROR_CODE,
        "Running tasks require --force for update",
        false,
      );
    }
    const previous = await this.releaseManager.readCurrent();
    log.info("applying pending release", { version: pending.version, force });
    await this.stopCore("update");
    this.state = "updating";
    await this.persistStatusSnapshot();
    try {
      await this.releaseManager.applyPendingWithTransaction(previous);
      this.activeRelease = pending;
      this.state = "starting";
      this.launchCore();
      await waitForUpdateReady(
        () => this.state,
        this.options.coreReadyTimeoutMs ?? CORE_READY_TIMEOUT_MS,
      );
      await this.releaseManager.completeUpdate();
      log.info("release applied", { version: pending.version });
      return { applied: true, version: pending.version };
    } catch (error) {
      this.enterUpdateRollback();
      // when the updated Core is not ready, the still-alive child must be stopped before restoring the current pointer.
      // otherwise the timeout path overwrites this.core and leaves the new Core behind, coexisting with the rolled-back old Core.
      if (this.core) {
        try {
          await this.stopCore("update-rollback");
        } catch (stopError) {
          log.error("failed to stop unhealthy release during rollback", stopError);
          await this.persistStatusSnapshot();
          throw stopError;
        }
      }
      // restore the current pointer so the next startup does not keep using the broken release.
      log.error("release apply failed, restoring previous current pointer", error);
      try {
        await this.releaseManager.restoreCurrent(previous);
        await this.releaseManager.completeUpdate();
      } catch (rollbackError: unknown) {
        this.state = "stop-failed";
        this.lastExitReason = `rollback pointer restore failed: ${updateErrorMessage(rollbackError)}`;
        await this.persistStatusSnapshot();
        throw createRollbackFailure(error, rollbackError);
      }
      this.activeRelease = previous;
      // rollback not only restores the pointer but immediately respawns the old release; otherwise the daemon stays
      // stopped and unusable, and the user must restart manually to recover service.
      this.state = "stopped";
      if (previous) {
        this.state = "starting";
        this.launchCore();
        try {
          await waitForUpdateReady(
            () => this.state,
            this.options.coreReadyTimeoutMs ?? CORE_READY_TIMEOUT_MS,
          );
        } catch (rollbackError) {
          log.error("previous release rollback failed", rollbackError);
          // when the old release's ready times out, only changing state would detach the still-alive Core, PID and lock from stopped; reuse stopCore to wait for exit/close, and stay stop-failed on failure.
          if (this.core) await this.stopCore("update-rollback");
          this.state = "stopped";
        }
      }
      await this.persistStatusSnapshot();
      throw error;
    }
  }

  public status(): ServerStatus {
    return {
      protocolVersion: SERVER_CLI_PROTOCOL_VERSION,
      state: this.state,
      pid: this.core?.pid ?? null,
      port: this.port,
      host: this.host,
      // status.version keeps the compatibility semantics of Core/current release; Supervisor's own version and release
      // are returned by the standalone runtime-identity control, avoiding new fields in the strict persisted schema that would break old-version rollback.
      version: this.activeRelease?.version ?? this.options.version,
      generation: this.generation,
      startedAt: this.startedAt,
      lastExitReason: this.lastExitReason,
      serviceRegistered: this.options.serviceRegistered ?? false,
      runningTaskCount: this.runningTaskCount,
      crashBudget: this.crashBudget.snapshot(),
      updatedAt: Date.now(),
    };
  }

  private runtimeIdentity(): RuntimeIdentity {
    return {
      supervisorVersion: this.options.version,
      ...(this.options.supervisorReleaseId
        ? { supervisorReleaseId: this.options.supervisorReleaseId }
        : {}),
      ...(this.activeRelease?.version ? { activeReleaseVersion: this.activeRelease.version } : {}),
      ...(this.activeRelease?.releaseId ? { activeReleaseId: this.activeRelease.releaseId } : {}),
      ...(this.coreVersion ? { coreVersion: this.coreVersion } : {}),
      ...(this.coreReleaseId ? { coreReleaseId: this.coreReleaseId } : {}),
    };
  }

  private launchCore(): void {
    const generation = ++this.generation;
    const child = this.options.launcher.launch(generation, this.activeRelease);
    this.core = child;
    this.clearCoreScopedStatus();
    log.info("launching server core", { generation, pid: child.pid });
    child.on("message", (raw: unknown) => this.handleCoreMessage(child, generation, raw));
    let terminalObserved = false;
    let spawnErrorReason: string | undefined;
    const handleTerminal = (reason: string): void => {
      if (terminalObserved) return;
      terminalObserved = true;
      if (this.core !== child || this.state === "stopping" || this.state === "stopped") return;
      // Bug cause: on Core startup failure, Core sends fatal and then exits; the old logic let the exit code overwrite the fatal, leaving status with only
      // "core exited code=1", so neither CLI nor remote could see why Core would not start (the 3.16.2 remote-timeout ticket).
      // the fatal is kept appended after the exit code, bounded by the status schema's 500-character cap.
      const exitReason = this.coreFatalMessage
        ? `${reason}: ${this.coreFatalMessage}`.slice(0, 500)
        : reason;
      if (this.state === "stop-failed") {
        // when stop already failed, keep holding the lock; a late terminal state only clears the dead child and must not count into the crash budget
        // or start a replacement Core. Release the control socket and data-root lock after the user retries stop.
        this.core = undefined;
        this.clearCoreScopedStatus();
        this.lastExitReason = exitReason;
        void this.persistStatusSnapshot();
        return;
      }
      this.core = undefined;
      this.clearCoreScopedStatus();
      this.state = "crashed";
      this.lastExitReason = exitReason;
      const decision = this.crashBudget.recordCrash();
      if (!decision.shouldRestart) {
        this.state = "crash-loop-stopped";
        log.error("server core crash budget exhausted, entering crash-loop-stopped", {
          lastExitReason: this.lastExitReason,
        });
        void this.persistStatusSnapshot();
        return;
      }
      log.warn("server core crashed, scheduling restart", {
        lastExitReason: this.lastExitReason,
        delayMs: decision.delayMs,
      });
      void this.persistStatusSnapshot();
      setTimeout(() => {
        if (this.state !== "crashed") return;
        this.state = "starting";
        this.launchCore();
      }, decision.delayMs).unref();
    };
    // when the fork's execPath does not exist or is not executable, Node emits error + close, never exit.
    // error and exit must share one terminal state, or an unhandled error would kill Supervisor and let the update's
    // already-written new current pointer bypass catch/rollback.
    child.once("error", (error: Error & { code?: string }) => {
      spawnErrorReason = `core spawn error code=${error.code ?? "unknown"}: ${error.message}`;
      this.lastExitReason = spawnErrorReason;
      log.error("server core process error", error);
      void this.persistStatusSnapshot();
    });
    child.once("exit", (code, signal) => {
      handleTerminal(
        spawnErrorReason ?? `core exited code=${code ?? "null"} signal=${signal ?? "none"}`,
      );
    });
    child.once("close", (code, signal) => {
      handleTerminal(
        spawnErrorReason ?? `core closed code=${code ?? "null"} signal=${signal ?? "none"}`,
      );
    });
  }

  private handleCoreMessage(child: ChildProcess, expectedGeneration: number, raw: unknown): void {
    // an old child's message listener survives across generations, and delayed heartbeat/ready
    // can overwrite the current Core's state. Messages must bind to the current child; ready must also match the startup generation.
    if (this.core !== child) return;
    // any IPC message from the current Core proves its event loop is running.
    this.coreSilentPeriods = 0;
    const parsed = coreMessageSchema.safeParse(raw);
    if (!parsed.success) {
      return;
    }
    const message = parsed.data;
    if (message.type === "ready") {
      // ready is valid only for the currently starting Core; late messages in stopping/stopped/stop-failed phases
      // must not resurrect a Supervisor that already settled or entered an uncertain terminal state.
      if (message.generation !== expectedGeneration || this.state !== "starting") return;
      this.state = "ready";
      this.host = message.host;
      this.port = message.port;
      this.generation = message.generation;
      this.startedAt = Date.now();
      this.coreVersion = message.version;
      this.coreReleaseId = message.releaseId;
      this.watchCoreLiveness(child);
      log.info("server core ready", {
        host: this.host,
        port: this.port,
        generation: this.generation,
      });
    } else if (message.type === "heartbeat" || message.type === "task-activity") {
      this.runningTaskCount = message.runningTaskCount;
      this.runningTasks = message.runningTasks;
      log.debug("core activity snapshot", {
        type: message.type,
        runningTaskCount: message.runningTaskCount,
      });
    } else if (message.type === "fatal") {
      this.coreFatalMessage = message.message;
      this.lastExitReason = message.message;
      log.error("server core reported fatal error", { message: message.message });
    } else if (message.type === "exit") {
      this.lastExitReason = message.reason;
      log.info("server core reported exit", { reason: message.reason });
    }
    void this.persistStatusSnapshot();
  }

  private enterUpdateRollback(): void {
    // after the candidate Core crashes, handleTerminal sets state crashed and schedules an auto-restart;
    // the state must leave crashed before rollback file operations, or the timer would respawn Core with the broken activeRelease.
    if (this.state === "crashed") this.state = "updating";
  }

  private watchCoreLiveness(child: ChildProcess): void {
    // Bug cause (ZCT-2113570821476302848): once Core's event loop was saturated with synchronous work, the process lived on but sent no heartbeat,
    // answered no handshake, and could not run the JS-level SIGTERM handler. Supervisor only applied the crash budget when Core exited,
    // status kept reporting ready, and Desktop's fallback serve --daemon only reused the same port - the device needed a manual kill -9.
    // fix: after ready, count heartbeat periods; SIGKILL after N consecutive periods with no IPC message, and the existing exit
    // handling restarts it as a crash. Count periods only, never compare clocks: when Supervisor itself is suspended the check does not run, so suspend time is not counted as silence.
    if (this.coreLivenessTimer) clearInterval(this.coreLivenessTimer);
    const timer = setInterval(() => {
      if (this.core !== child || this.state !== "ready") return;
      this.coreSilentPeriods += 1;
      if (this.coreSilentPeriods < CORE_UNRESPONSIVE_HEARTBEAT_PERIODS) return;
      clearInterval(timer);
      this.coreLivenessTimer = undefined;
      const silentMs = this.coreSilentPeriods * CORE_HEARTBEAT_INTERVAL_MS;
      this.coreFatalMessage = `core unresponsive: no IPC message for ${silentMs}ms`;
      log.warn("server core unresponsive, sending SIGKILL", {
        pid: child.pid,
        generation: this.generation,
        silentMs,
      });
      child.kill("SIGKILL");
    }, CORE_HEARTBEAT_INTERVAL_MS);
    timer.unref();
    this.coreLivenessTimer = timer;
  }

  private clearCoreScopedStatus(): void {
    if (this.coreLivenessTimer) clearInterval(this.coreLivenessTimer);
    this.coreLivenessTimer = undefined;
    this.coreSilentPeriods = 0;
    this.host = null;
    this.port = null;
    this.startedAt = null;
    this.runningTaskCount = 0;
    this.runningTasks = undefined;
    this.coreVersion = undefined;
    this.coreReleaseId = undefined;
    this.coreFatalMessage = undefined;
  }

  private async handleControl(request: ControlRequest): Promise<unknown> {
    switch (request.command) {
      case "ping":
        return { protocolVersion: SERVER_CLI_PROTOCOL_VERSION };
      case "status":
        return this.status();
      case "running-tasks":
        return this.runningTasks ?? null;
      case "runtime-identity":
        return this.runtimeIdentity();
      case "stop":
        this.startAcknowledgedLifecycleOperation("stop", () =>
          this.stopInternal("control request"),
        );
        return { stopping: true };
      case "prepare-update":
        return {
          status: this.runningTaskCount ? "blocked" : "ready",
          runningTaskCount: this.runningTaskCount,
        };
      case "apply-update":
        return await this.runLifecycleOperation("update", () =>
          this.applyUpdate(request.force === true),
        );
      case "prepare-uninstall":
        return {
          status: this.runningTaskCount ? "blocked" : "ready",
          runningTaskCount: this.runningTaskCount,
        };
      case "confirm-uninstall":
        if (request.confirmation !== "DELETE")
          throw new Error("Uninstall confirmation must be DELETE");
        // Bug fix: the spec requires checking running tasks before uninstall (R2-CLI-10). The old implementation only had
        // prepare-uninstall return blocked with no caller consuming it, while confirm-uninstall
        // stopped Core and deleted data directly, interrupting running tasks without notice. Enforce the guard at the last line of defense here,
        // returning a structured error and keeping the original state when tasks are running.
        if (this.runningTaskCount > 0) {
          throw new Error(
            `Cannot uninstall while ${this.runningTaskCount} task(s) are running; stop the server first`,
          );
        }
        log.info("uninstall confirmed, stopping server");
        this.startAcknowledgedLifecycleOperation("uninstall", () => this.stopInternal("uninstall"));
        return { uninstalled: true };
    }
  }

  private runLifecycleOperation<T>(
    kind: LifecycleOperationKind,
    operation: () => Promise<T>,
  ): Promise<T> {
    this.assertLifecycleOperationCanStart(kind);
    const active = this.lifecycleOperation;
    if (active) {
      return active.promise as Promise<T>;
    }
    const promise = Promise.resolve().then(operation);
    this.lifecycleOperation = { kind, promise };
    void promise.then(
      () => {
        if (this.lifecycleOperation?.promise === promise) this.lifecycleOperation = undefined;
      },
      () => {
        if (this.lifecycleOperation?.promise === promise) this.lifecycleOperation = undefined;
      },
    );
    return promise;
  }

  private startAcknowledgedLifecycleOperation(
    kind: LifecycleOperationKind,
    operation: () => Promise<unknown>,
  ): void {
    // ack-type requests must also check the gate before replying; a later-rejecting background Promise would make the client believe
    // stop/uninstall was accepted while only leaving a conflict in Supervisor's log.
    this.assertLifecycleOperationCanStart(kind);
    const started = this.runLifecycleOperation(kind, async () => {
      // a control response must be written back to the original socket first; closing the control server directly would deadlock with dispatch.
      await new Promise<void>((resolve) => setImmediate(resolve));
      return await operation();
    });
    void started.catch((error: unknown) => {
      log.error(`lifecycle operation ${kind} failed`, error);
    });
  }

  private assertLifecycleOperationCanStart(kind: LifecycleOperationKind): void {
    const active = this.lifecycleOperation;
    if (!active || (kind === "stop" && active.kind === "stop")) return;
    throw new ControlRequestError(
      "operation-in-progress",
      `Lifecycle operation ${active.kind} is already in progress`,
      true,
    );
  }
}
