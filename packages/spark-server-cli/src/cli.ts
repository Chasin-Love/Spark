/* eslint-disable max-lines -- Server lifecycle, first install, migration and uninstall commands share one CLI parsing and security boundary. */
import { fork } from "node:child_process";
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { isPublicSparkErrorCode, SPARK_VERSION } from "@spark/shared";
import { prepareServerCredentialFile } from "@spark/shared/credential-security";
import { SourceServerWorkspaceAliasRepo } from "@spark/services/node";
import {
  CORE_KILL_TIMEOUT_MS,
  CORE_READY_TIMEOUT_MS,
  CORE_STOP_GRACE_TIMEOUT_MS,
  SERVER_READY_WAIT_TIMEOUT_MS,
  SERVER_CREDENTIAL_FORMAT,
  SERVER_CREDENTIAL_FORMAT_ENV,
  controlRequestSchema,
  createStoppedServerStatus,
  serverStatusSchema,
  type ServerStatus,
} from "./contracts.js";
import { requestControl } from "./ipc/controlClient.js";
import type { ServiceDescriptor } from "./platform/serviceManager.js";
import {
  resolveCanonicalServerLayout,
  resolveServerLayout,
  validateUninstallTarget,
} from "./runtime/paths.js";
import { validateServerInstallOwnership } from "./runtime/installationOwnership.js";
import { createReleaseAgentWiring, type BundledAgentWiring } from "./runtime/agentWiring.js";
import { writeStableLauncher } from "./runtime/stableLauncher.js";
import {
  runLocalArchiveUpdateCommand,
  runUpdateCommand,
  type UpdateDaemonHandoff,
} from "./runtime/updateCommand.js";
import { DataRootLock } from "./runtime/lock.js";
import { ReleaseManager } from "./runtime/releaseManager.js";
import { createUpdateDaemonHandoff } from "./runtime/updateHandoff.js";
import {
  acquireUninstallLock,
  describeLockInspection,
  removeRunContentsExceptLock,
} from "./runtime/uninstallGuard.js";
import { readPersistedStatus, readPersistedStatusDetailed } from "./runtime/statusSnapshot.js";
import {
  isStoppedServerStatus,
  readStatusForStopWithoutControl,
  stopSupervisorAndWait,
  waitForServerStopped,
} from "./runtime/shutdownWait.js";
export { readPersistedStatus } from "./runtime/statusSnapshot.js";
import {
  hasLegacyServiceRegistration,
  unregisterInstalledService,
  unregisterLegacyServiceForRoot,
} from "./runtime/serviceInstallation.js";
import { ProxyStdioError, runProxyStdio } from "./server-core/proxyStdio.js";

export interface CliIO {
  stdout?: { write(value: string): void };
  stderr?: { write(value: string): void };
  confirm?: (prompt: string) => Promise<string>;
  legacyDelegate?: (argv: readonly string[]) => Promise<number>;
}

export interface ServerCliRuntimeOptions {
  bundledAgentWiring?: BundledAgentWiring | null;
  proxyStdioStreams?: { input: Readable; output: Writable };
  workspaceAliasRepo?: Pick<SourceServerWorkspaceAliasRepo, "retryFailedWorkspace">;
  /** the process/service manager is the update coordinator's external boundary; tests can inject a controlled implementation. */
  updateDaemonHandoff?: UpdateDaemonHandoff;
}

const stdout = (io: CliIO, value: unknown): void =>
  io.stdout?.write(`${typeof value === "string" ? value : JSON.stringify(value)}\n`);
const stderr = (io: CliIO, value: unknown): void =>
  io.stderr?.write(`${value instanceof Error ? value.message : String(value)}\n`);

async function acquireLifecycleCommandLock(
  layout: ReturnType<typeof resolveServerLayout>,
  conflictMessage: string,
): Promise<DataRootLock> {
  const lock = new DataRootLock(layout.updateLockFile);
  try {
    await lock.acquire();
    return lock;
  } catch (error) {
    if (error instanceof Error && error.message.includes("already running")) {
      throw new Error(conflictMessage, { cause: error });
    }
    throw error;
  }
}

export function serviceRegistrationEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SPARK_SERVER_SKIP_SERVICE_REGISTRATION !== "1";
}

export function daemonStartupMode(env: NodeJS.ProcessEnv = process.env): "service" | "fallback" {
  return serviceRegistrationEnabled(env) ? "service" : "fallback";
}

export function isRegisteredServiceEntry(args: readonly string[]): boolean {
  return args.includes("--service-entry");
}

export const SERVER_SERVICE_ARGS = ["serve", "--supervisor"] as const;

export function shouldRegisterService(
  daemonRequested: boolean,
  supervisorProcess: boolean,
): boolean {
  return daemonRequested && !supervisorProcess;
}

export async function runServerCli(
  argv: readonly string[],
  io: CliIO = {},
  runtimeOptions: ServerCliRuntimeOptions = {},
): Promise<number> {
  const json = argv.includes("--json");
  try {
    const parsed = parseServerCliArguments(argv);
    const command = parsed.argv[0];
    if (command === "version" || command === "--version") {
      // Bug cause: Server --version used to fall into the legacy delegate, and its actual output depended on the neighboring Agent
      // spark.cjs, so Desktop probe could not reliably judge Server compatibility.
      stdout(io, json ? { product: "zcode-server", version: SPARK_VERSION } : SPARK_VERSION);
      return 0;
    }
    const proxyStdioRequested =
      command === "proxy-stdio" || (command === "server" && parsed.argv[1] === "proxy-stdio");
    const migrateRetryRequested = command === "migrate" && parsed.argv[1] === "retry";
    if (!command) {
      return await (io.legacyDelegate?.(parsed.argv) ?? delegateLegacyCli(parsed.argv, io));
    }
    // symlink aliases of the same physical data-root would derive different control endpoints and OS service
    // identities. Lifecycle commands converge the root before any IO, so a second Supervisor cannot register twice past the probe.
    const layout =
      ["serve", "status", "stop", "restart", "update", "uninstall"].includes(command) ||
      proxyStdioRequested ||
      migrateRetryRequested
        ? await resolveCanonicalServerLayout(parsed.layout.serverRoot)
        : parsed.layout;
    if (["serve", "update"].includes(command) && parsed.argv.includes("--prepare-credentials")) {
      // Desktop's online update runs before ensureDaemon; the same persistent key must be prepared before a candidate Core starts too.
      // when the shared library is already pinned as a system library by the co-located Desktop, switch to Server's own library (ZCT-2120452663971209216),
      // and Core picks the credential file by the same fact at startup.
      await prepareServerCredentialFile({
        sharedFilePath: layout.sharedCredentialsFile,
        serverFilePath: layout.serverCredentialsFile,
      });
    }
    if (proxyStdioRequested) {
      try {
        await runProxyStdio({
          layout,
          input: runtimeOptions.proxyStdioStreams?.input ?? process.stdin,
          output: runtimeOptions.proxyStdioStreams?.output ?? process.stdout,
        });
        return 0;
      } catch (error) {
        const code = error instanceof ProxyStdioError ? error.code : "proxy-stdio-failed";
        io.stderr?.write(
          `${JSON.stringify({ ok: false, code, error: error instanceof Error ? error.message : String(error) })}\n`,
        );
        return 1;
      }
    }
    if (migrateRetryRequested) {
      const pathIndex = parsed.argv.indexOf("--path");
      const workspacePath = pathIndex >= 0 ? parsed.argv[pathIndex + 1] : undefined;
      if (!workspacePath) throw new Error("migrate retry requires --path");
      if (!isAbsolute(workspacePath)) throw new Error("migrate retry --path must be absolute");
      const result = await (
        runtimeOptions.workspaceAliasRepo ?? new SourceServerWorkspaceAliasRepo()
      ).retryFailedWorkspace(workspacePath);
      stdout(io, json ? { ok: true, ...result } : `Migration recovered: ${result.canonicalKey}`);
      return 0;
    }
    switch (command) {
      case "serve":
        return await runServe(parsed.argv.slice(1), io, json, layout, runtimeOptions);
      case "stop":
        // Bug cause: runControl takes no argv, so `stop --wait` was once treated as an ack-type stop returning immediately,
        // and the desktop reported "stopped" while the remote still held the lock. --wait must go through the unified stop wait.
        if (parsed.argv.includes("--wait")) return await runStopAndWait(io, layout);
        return await runControl(command, io, json, {}, layout);
      case "restart": {
        // the same lifecycle command lock as update / uninstall: with concurrent machines or terminals, a restart must not stop a service being taken over
        // by an update or uninstall. When the lock is held, fail directly (no waiting, no stopping the running service), reusing uninstall's conflict output.
        const restartLock = await acquireLifecycleCommandLock(
          layout,
          "A Spark Server update is already running",
        );
        try {
          return await runRestart(io, json, layout, runtimeOptions);
        } finally {
          await restartLock.release();
        }
      }
      case "status":
      case "running-tasks":
        return await runControl(command, io, json, {}, layout);
      case "update": {
        const updateLock = await acquireLifecycleCommandLock(
          layout,
          "Another Spark Server update is already running",
        );
        const updateDaemonHandoff =
          runtimeOptions.updateDaemonHandoff ?? createUpdateDaemonHandoff();
        try {
          if (parsed.argv.includes("--from-archive")) {
            return await runLocalArchiveUpdateCommand(
              parsed.argv,
              io,
              json,
              layout,
              () => requestApplyUpdate(layout, parsed.argv.includes("--force")),
              updateDaemonHandoff,
            );
          }
          return await runUpdateCommand(
            parsed.argv,
            io,
            json,
            layout,
            () => requestApplyUpdate(layout, parsed.argv.includes("--force")),
            updateDaemonHandoff,
          );
        } finally {
          await updateLock.release();
        }
      }
      case "uninstall": {
        const uninstallLock = await acquireLifecycleCommandLock(
          layout,
          "A Spark Server update is already running",
        );
        try {
          return await runUninstall(io, json, layout);
        } finally {
          await uninstallLock.release();
        }
      }
      default:
        return await (io.legacyDelegate?.(parsed.argv) ?? delegateLegacyCli(parsed.argv, io));
    }
  } catch (error: unknown) {
    if (json) {
      const structured =
        error && typeof error === "object"
          ? (error as { code?: unknown; retryable?: unknown })
          : null;
      const publicCode = isPublicSparkErrorCode(structured?.code) ? structured.code : undefined;
      stdout(io, {
        ok: false,
        ...(publicCode ? { code: publicCode } : {}),
        ...(publicCode && typeof structured?.retryable === "boolean"
          ? { retryable: structured.retryable }
          : {}),
        error: error instanceof Error ? error.message : String(error),
      });
    } else stderr(io, error);
    return 1;
  }
}

function parseServerCliArguments(argv: readonly string[]): {
  argv: readonly string[];
  layout: ReturnType<typeof resolveServerLayout>;
} {
  const rootOptionIndexes = argv.flatMap((value, index) =>
    value === "--server-root" ? [index] : [],
  );
  if (rootOptionIndexes.length > 1) throw new Error("--server-root may only be specified once");
  const rootOptionIndex = rootOptionIndexes[0];
  if (rootOptionIndex === undefined) return { argv, layout: resolveServerLayout() };
  const serverRoot = argv[rootOptionIndex + 1];
  if (!serverRoot) throw new Error("--server-root requires an absolute path");
  if (!isAbsolute(serverRoot)) throw new Error("--server-root must be an absolute path");
  return {
    argv: argv.filter(
      (_value, index) => index !== rootOptionIndex && index !== rootOptionIndex + 1,
    ),
    layout: resolveServerLayout(serverRoot),
  };
}

async function runServe(
  args: readonly string[],
  io: CliIO,
  json: boolean,
  layout: ReturnType<typeof resolveServerLayout>,
  runtimeOptions: ServerCliRuntimeOptions,
): Promise<number> {
  const daemonRequested = args.includes("--daemon");
  const supervisorProcess = args.includes("--supervisor");
  if (shouldRegisterService(daemonRequested, supervisorProcess)) {
    // failure details come only from Supervisor failure records written after this startup (R2 §7.1).
    const startupStartedAt = Date.now();
    let startupMode = daemonStartupMode();
    const platform =
      process.platform === "darwin" || process.platform === "linux" ? process.platform : "win32";
    if (startupMode === "service") {
      const { isServiceManagerAvailable } = await import("./platform/serviceManager.js");
      if (!(await isServiceManagerAvailable(platform))) {
        // Bug cause: SSH used to equate the transport type with "must have systemd --user/launchd".
        // containers, minimal systems and non-interactive sessions without a user bus therefore always failed to connect after install.
        startupMode = "fallback";
      }
    }
    const legacyIdentityMigration =
      startupMode === "service" && (await hasLegacyServiceRegistration(layout));
    const existing = await readControlStatus(layout, 500);
    if (existing && (existing.state === "ready" || existing.state === "starting")) {
      // Bug cause: fallback can now be the normal result of a failed systemd install. The old logic stopped the idle
      // fallback when a service manager was available and re-registered, so reconnect just failed registration and respawned again; with a running task it errored outright, blocking the connection.
      // a live daemon is always reused; only an old-identity service on the same root still needs migration.
      if (!legacyIdentityMigration) {
        // Bug cause: reusing a starting Supervisor once returned exit 0 with port:null immediately; Desktop accepts only port-carrying
        // success results, so it reported "did not report a valid ingress port" while the daemon became ready as usual.
        const reused = existing.state === "ready" ? existing : await waitForControlReady(layout);
        if (json) stdout(io, reused);
        else
          stdout(io, `Spark Server ${reused.state} at ${reused.host ?? ""}:${reused.port ?? ""}`);
        return 0;
      }
      if (existing.runningTaskCount > 0) {
        throw new Error(
          `Cannot replace legacy service daemon while ${existing.runningTaskCount} task(s) are running; stop the server first`,
        );
      }
      // an old-identity daemon holds the data-root lock; registering and starting a new identity directly would only
      // spawn a Supervisor that lock-conflicts at once. When idle, settle the old daemon first, then register the new identity.
      await stopSupervisorAndWait(layout, "legacy service migration");
    } else if (existing?.state === "stop-failed" && existing.pid === null) {
      // Bug cause: a stop-failed Supervisor that observed Core's late terminal state still held the lock and control socket;
      // starting directly would only lock-conflict the new Supervisor, and the device could not recover before a manual stop. When no live Core exists,
      // the original owner settles per the stop contract; if the pid still exists, no stop is sent and the lock stays fail-closed.
      await stopSupervisorAndWait(layout, "stop-failed restart");
    }
    // an existing Supervisor that is neither reused nor stopped (e.g. crash-loop-stopped) still runs and holds the lock;
    // when the wait fails, surface its live state on control.
    const unreusedSupervisor =
      existing &&
      existing.state !== "ready" &&
      existing.state !== "starting" &&
      !(existing.state === "stop-failed" && existing.pid === null)
        ? existing
        : undefined;
    const baselineUpdatedAt = (await readPersistedStatus(layout))?.updatedAt ?? 0;
    let serviceStarted = false;
    let serviceFallbackReason: string | undefined;
    let childEarlyExit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    let reapForkedSupervisor: (() => Promise<void>) | undefined;
    let registeredServiceDescriptor: ServiceDescriptor | undefined;
    if (startupMode === "service") {
      const {
        createDaemonServiceDescriptor,
        isServiceLoadFailure,
        registerService,
        serviceDescriptorPath,
      } = await import("./platform/serviceManager.js");
      await writeStableLauncher(layout, platform, {
        command: process.execPath,
        entry: process.argv[1] ?? fileURLToPath(import.meta.url),
      });
      const descriptor = createDaemonServiceDescriptor({ platform, layout });
      await mkdir(layout.serviceDir, { recursive: true, mode: 0o700 });
      const descriptorPath = serviceDescriptorPath(layout, descriptor);
      await writeFile(descriptorPath, descriptor.content, "utf8");
      await unregisterLegacyServiceForRoot(layout);
      try {
        await registerService(descriptor, descriptorPath);
        serviceStarted = true;
        registeredServiceDescriptor = descriptor;
      } catch (error) {
        // Bug cause: the capability probe only proved the user manager's bus was reachable. enable has the manager read the unit with its own group list and
        // mount view; groups that joined after the manager started, and the manager's private /tmp, keep it from reading the server root.
        // the old rule returned that failure directly, so every SSH reconnect failed while the same root's detached fallback ran fine.
        // when the install stage fails, no unit was started this run: switch to fallback with the reason attached; when the start stage fails, the unit is already enabled,
        // and unmarked-stage errors (launchd / Task Scheduler) cannot confirm the scene either, so they are returned as-is.
        if (!isServiceLoadFailure(error)) throw error;
        serviceFallbackReason = (error as Error).message.trim();
        if (!json)
          stderr(io, `Starting Spark Server in detached fallback mode: ${serviceFallbackReason}`);
      }
    }
    if (!serviceStarted) {
      // Bug cause: when the archive bootstrap coordinated an update, import.meta.url pointed at the temp extraction directory, which
      // gets cleaned after handoff. fallback must reuse this run's target release's real argv entry.
      const supervisorEntry = process.argv[1] ?? fileURLToPath(import.meta.url);
      const child = fork(
        supervisorEntry,
        [...SERVER_SERVICE_ARGS, "--server-root", layout.serverRoot],
        {
          detached: true,
          stdio: "ignore",
          env: {
            ...process.env,
            SPARK_DATA_BASE_DIR: layout.dataBaseDir,
            SPARK_SERVER_ROOT: layout.serverRoot,
          },
        },
      );
      child.unref();
      // Supervisor is a standalone daemon and needs no CLI<->Supervisor IPC channel kept; closing that channel
      // so the one-shot `serve --daemon` CLI can really exit after returning ready.
      child.disconnect();
      // the child Supervisor starts detached + stdio ignore and exits silently on startup failures like lock conflicts;
      // record the early-exit info so the wait loop reports the real reason immediately.
      const childExited = new Promise<void>((resolve) => {
        child.once("exit", (code, signal) => {
          childEarlyExit = { code, signal };
          resolve();
        });
      });
      reapForkedSupervisor = async () => {
        // an unref'd child no longer holds the event loop; without re-ref-ing, the CLI would exit silently before exit arrives.
        child.ref();
        child.kill("SIGKILL");
        await childExited;
      };
    }
    // Bug cause (ZCT-2117253090228297728 / ZCT-2117275161536565248): when this startup wrote no state, the error had only the original first sentence
    // while the reasons all lived on the remote: the existing Supervisor stuck at crash-loop-stopped, the new Supervisor failing before writing state (fallback output
    // discarded by stdio:ignore, OS service output only in the journal), or the unit not executable or terminated. On wait failure, append the facts the CLI already has.
    const readStartupFailureFacts = async (): Promise<string[]> => {
      const facts: string[] = [];
      if (unreusedSupervisor) {
        facts.push(
          `running supervisor: state=${unreusedSupervisor.state}${unreusedSupervisor.lastExitReason ? `, last exit: ${unreusedSupervisor.lastExitReason}` : ""}`,
        );
      }
      const supervisorFailure = await readSupervisorStartupFailure(layout, startupStartedAt);
      if (supervisorFailure) facts.push(`supervisor: ${supervisorFailure}`);
      if (registeredServiceDescriptor) {
        const { describeServiceState } = await import("./platform/serviceManager.js");
        const serviceState = await describeServiceState(registeredServiceDescriptor);
        if (serviceState) facts.push(`service: ${serviceState}`);
      }
      return facts;
    };
    let started: ServerStatus;
    try {
      started = await waitForPersistedStatus(
        layout,
        "ready",
        baselineUpdatedAt,
        () =>
          childEarlyExit
            ? `Spark Server daemon exited before ready (code=${childEarlyExit.code ?? "null"} signal=${childEarlyExit.signal ?? "none"})`
            : undefined,
        serviceStarted,
        readStartupFailureFacts,
      );
    } catch (error) {
      // Bug cause: after the CLI gave up waiting, a slow-cold-start fallback Supervisor would still take the lock and become ready, so the caller got
      // a failure contradicting the remote facts, and the update rollback's stop could miss it (not yet listening on control) and then race the lock.
      // the fallback Supervisor is forked by this CLI, so the CLI is its only owner: force-kill it and wait for exit before reporting failure
      // (Core settles itself via IPC disconnect; a leftover lock is taken over by the next owner as stale). An OS service belongs to the service manager and is not stopped beyond authority.
      await reapForkedSupervisor?.();
      throw error;
    }
    // the fallback reason belongs to this startup result only; it is not written into status.json.
    if (json) stdout(io, serviceFallbackReason ? { ...started, serviceFallbackReason } : started);
    else stdout(io, `Spark Server ${started.state} at ${started.host ?? ""}:${started.port ?? ""}`);
    process.stdin.pause();
    process.stdin.destroy();
    return 0;
  }
  const daemon = supervisorProcess;
  const { Supervisor } = await import("./supervisor/supervisor.js");
  const serviceRegistered = supervisorProcess && isRegisteredServiceEntry(args);
  // failures before the first state write (reading current, install ownership, taking the data-root lock) leave a diagnostic record, for the CLI that initiated serve --daemon
  // to carry into the error details; a foreground serve prints the error to the user directly and needs no record.
  const recordStartupFailure = async (error: unknown): Promise<never> => {
    if (supervisorProcess) await recordSupervisorStartupFailure(layout, error);
    throw error;
  };
  const executingRelease = await new ReleaseManager(layout)
    .readCurrent()
    .catch(recordStartupFailure);
  const executingEntry = process.argv[1] ?? fileURLToPath(import.meta.url);
  const executingReleaseDir = dirname(dirname(resolve(executingEntry)));
  const supervisorReleaseId =
    executingRelease?.releaseId &&
    resolve(executingRelease.releaseDir) === resolve(executingReleaseDir)
      ? executingRelease.releaseId
      : undefined;
  let foregroundStopped: (() => void) | undefined;
  const supervisor = new Supervisor({
    layout,
    launcher: {
      launch: (generation, release) => {
        const runtimeRoot = release?.releaseDir ? join(release.releaseDir, "runtime") : null;
        const corePath = runtimeRoot
          ? join(runtimeRoot, "server-core.js")
          : fileURLToPath(new URL("./server-core.js", import.meta.url));
        const runtimeNode = runtimeRoot
          ? join(runtimeRoot, process.platform === "win32" ? "node.exe" : "node")
          : process.execPath;
        const inheritedEnv = {
          ...process.env,
          SPARK_DATA_BASE_DIR: layout.dataBaseDir,
          SPARK_SERVER_ROOT: layout.serverRoot,
        };
        const releaseWiring = runtimeRoot
          ? createReleaseAgentWiring(runtimeRoot, runtimeNode, inheritedEnv)
          : runtimeOptions.bundledAgentWiring;
        return fork(corePath, [String(generation)], {
          execPath: runtimeNode,
          env: {
            ...inheritedEnv,
            [SERVER_CREDENTIAL_FORMAT_ENV]: String(SERVER_CREDENTIAL_FORMAT),
            ...releaseWiring,
            ...(runtimeRoot ? { SPARK_SERVER_RUNTIME_ROOT: runtimeRoot } : {}),
            ...(release?.releaseId ? { SPARK_SERVER_RELEASE_ID: release.releaseId } : {}),
          },
          stdio: ["ignore", "ignore", "ignore", "ipc"],
        });
      },
    },
    version: SPARK_VERSION,
    ...(supervisorReleaseId ? { supervisorReleaseId } : {}),
    serviceRegistered,
    onStopped: () => {
      process.stdin.pause();
      foregroundStopped?.();
      if (supervisorProcess) process.disconnect?.();
    },
    // after losing the server root, the control server is still listening and return cannot end the process; closing it would path-delete the new owner's socket.
    // a missing lock file is an abnormal exit: the OS service respawns the real owner per Restart=on-failure / KeepAlive.
    // Bug cause: it also exited 1 when the lock had already been taken over by another owner. Two hosts sharing one home each judged the other's live lock stale,
    // and their service managers took turns restarting and taking over, killing Core every round. The new owner is already running; exit 0 so the service manager stops restarting.
    onServerRootLost: (loss) => process.exit(loss === "missing" ? 1 : 0),
  });
  await supervisor.start().catch(recordStartupFailure);
  let status: ServerStatus;
  try {
    status = await waitForSupervisorReady(supervisor);
  } catch (error) {
    // when Core enters crash-loop, the error must not be thrown straight to the CLI top level: the control
    // socket still holds the event loop and the foreground process would zombie; after the user's Ctrl+C (whose signal handler is not yet registered,
    // so the default force-kill applies) the lock file and socket remain, and every later serve reports "already running".
    // a startup failure must first stop Supervisor to settle the lock and socket, then rethrow.
    await supervisor.stop("startup-failed").catch(() => undefined);
    throw error;
  }
  if (json) stdout(io, status);
  else stdout(io, `Spark Server ${status.state} at ${status.host ?? ""}:${status.port ?? ""}`);
  await new Promise<void>((resolve) => {
    foregroundStopped = resolve;
    if (!daemon) {
      const finish = () => {
        void supervisor.stop("signal").then(() => resolve());
      };
      process.once("SIGINT", finish);
      process.once("SIGTERM", finish);
    }
  });
  return 0;
}

// apply-update's server-side worst path contains old Core stop, new Core ready wait, new Core rollback stop,
// old Core ready wait, and another stop after old Core ready timeout - three stop budgets plus two ready budgets,
// with margin for current/pending file operations and IPC scheduling. The client timeout must cover the full rollback path,
// or the CLI misreports a timeout while update is still running in the background (R2-CLI-08).
export const APPLY_UPDATE_TIMEOUT_MS =
  3 * (CORE_STOP_GRACE_TIMEOUT_MS + CORE_KILL_TIMEOUT_MS) + 2 * CORE_READY_TIMEOUT_MS + 30_000;

async function requestApplyUpdate(
  layout: ReturnType<typeof resolveServerLayout>,
  force: boolean,
): Promise<unknown> {
  return await requestControl(
    layout.controlEndpoint,
    { command: "apply-update", ...(force ? { force: true } : {}) },
    APPLY_UPDATE_TIMEOUT_MS,
  );
}

async function runControl(
  command: string,
  io: CliIO,
  json: boolean,
  extra: Record<string, unknown> = {},
  layout = resolveServerLayout(),
): Promise<number> {
  const request = controlRequestSchema.parse({ id: "cli", command, ...extra });
  let result: unknown;
  try {
    result = await requestControl(
      layout.controlEndpoint,
      request,
      command === "apply-update" ? APPLY_UPDATE_TIMEOUT_MS : undefined,
    );
  } catch (error: unknown) {
    if (command === "status") {
      const persisted = await readPersistedStatusDetailed(layout);
      result = persisted.status ?? createStoppedServerStatus(SPARK_VERSION);
    } else if (command === "stop") {
      // a missing snapshot means the daemon never wrote state; report it as stopped.
      result =
        (await readStatusForStopWithoutControl(layout, error)) ??
        createStoppedServerStatus(SPARK_VERSION);
    } else {
      throw error;
    }
  }
  if (json) stdout(io, result);
  else stdout(io, result ?? "ok");
  return 0;
}

/**
 * `stop --wait`: outputs the final ServerStatus only after the data-root lock is released and status is a stopped newer than the baseline (R2 §8.1).
 * succeeds immediately when the daemon is not running (lock missing or stale); stop-failed and control timeouts fail with public error codes.
 */
async function runStopAndWait(
  io: CliIO,
  layout: ReturnType<typeof resolveServerLayout>,
): Promise<number> {
  await stopSupervisorAndWait(layout, "stop");
  const persisted = await readPersistedStatusDetailed(layout);
  const status = persisted.status;
  // with Supervisor dead, the snapshot may still show its pre-death ready; the output expresses only the final fact "stopped".
  stdout(
    io,
    isStoppedServerStatus(status)
      ? status
      : createStoppedServerStatus(SPARK_VERSION, {
          serviceRegistered: status?.serviceRegistered ?? false,
        }),
  );
  return 0;
}

/**
 * restarts the whole process tree (R2 §8.1), coordinated by the initiating CLI, not bootstrapped inside the lock-holding Supervisor.
 *
 * Bug cause: the old `restart` only had Supervisor swap Core in-process via control, leaving Supervisor and crash budgets unchanged;
 * it errored outright when the daemon was not running or Supervisor was dead with a leftover socket, and `crash-loop-stopped` could not self-recover.
 * now the unified stop-wait settles the existing Supervisor first (lock missing or stale counts as not running, stop skipped; a new
 * `stop-failed` fails with a public code and starts no new instance), then starts per `serve --daemon` and waits for ready. This process runs
 * from the current release via the stable launcher, and the start mode follows the same environment judgment (OS service / detached fallback).
 */
async function runRestart(
  io: CliIO,
  json: boolean,
  layout: ReturnType<typeof resolveServerLayout>,
  runtimeOptions: ServerCliRuntimeOptions,
): Promise<number> {
  await stopSupervisorAndWait(layout, "restart");
  return await runServe(["--daemon"], io, json, layout, runtimeOptions);
}

async function runUninstall(
  io: CliIO,
  json: boolean,
  layout: ReturnType<typeof resolveServerLayout>,
): Promise<number> {
  const first = await (io.confirm?.("Type DELETE to uninstall Spark Server: ") ??
    Promise.resolve(""));
  if (first !== "DELETE") throw new Error("Uninstall cancelled");
  const second = await (io.confirm?.("Type DELETE again to confirm: ") ?? Promise.resolve(""));
  if (second !== "DELETE") throw new Error("Uninstall cancelled");
  // the same --server-root must not be both the allowlist root and the deletion target: containment
  // always holds, and any absolute directory could be recursively deleted by the uninstall flow. Install ownership must be verified before stopping the service.
  const ownership = await validateServerInstallOwnership(layout);
  try {
    await runControl("confirm-uninstall", io, json, { confirmation: "DELETE" }, layout);
  } catch (error: unknown) {
    const persisted = await readPersistedStatusDetailed(layout);
    if (isStoppedServerStatus(persisted.status))
      return await finishUninstall(io, json, layout, ownership);
    const lockInspection = await new DataRootLock(layout.lockFile).inspect();
    if (lockInspection.state === "active") {
      throw new Error(`Cannot uninstall while Server lock is held by pid ${lockInspection.pid}`, {
        cause: error,
      });
    }
    if (lockInspection.state === "invalid" || lockInspection.state === "unreadable") {
      throw new Error(
        `Cannot verify Server shutdown before uninstall (${describeLockInspection(lockInspection)})`,
        { cause: error },
      );
    }
  }
  await waitForServerStopped(layout);
  return await finishUninstall(io, json, layout, ownership);
}

async function finishUninstall(
  io: CliIO,
  json: boolean,
  layout: ReturnType<typeof resolveServerLayout>,
  ownership: Awaited<ReturnType<typeof validateServerInstallOwnership>>,
): Promise<number> {
  await unregisterInstalledService(layout);
  const uninstallLock = await acquireUninstallLock(layout);
  // root cause: deleting install.json would generate a new device identity while data remains, and the App would archive the original connection and split out a new device.
  // a formal uninstall removes only runtime assets; identity stays with user data, and uninstall state is still guarded by uninstalled.json.
  const uninstallEntries = [
    "releases",
    "run",
    "cache",
    "bin",
    "service",
    "current.json",
    "pending.json",
    "downgrade.json",
    "uninstalled.json",
    "update-transaction.json",
    "node",
    "zcode-server.cjs",
    "agents",
    "build",
    "tools",
  ] as const;
  try {
    for (const entry of uninstallEntries) {
      const target = validateUninstallTarget(
        ownership.canonicalServerRoot,
        join(ownership.canonicalServerRoot, entry),
      );
      if (!target.ok || !target.canonicalPath) {
        throw new Error(`Unsafe uninstall target: ${target.reason ?? "unknown"}`);
      }
      if (entry === "run") {
        await removeRunContentsExceptLock(layout);
      } else {
        await rm(target.canonicalPath, { recursive: true, force: true });
      }
    }
    const preservedPaths = (await readdir(ownership.canonicalServerRoot))
      .filter((entry) => entry !== "run")
      .sort();
    // server root may be explicitly user-specified, so unknown content must not be recursively deleted. Uninstall cleans only the
    // Spark allowlist above, and writes what it kept into the result for user audit. Persist the marker first, then release the lock,
    // so a concurrent Supervisor stays fail-closed even in the last window of deleting the run directory.
    await writeFile(
      layout.uninstalledFile,
      `${JSON.stringify({ uninstalled: true, uninstalledAt: Date.now(), version: SPARK_VERSION, preservedPaths }, null, 2)}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    await uninstallLock.release();
    await rm(layout.runDir, { recursive: true, force: true });
    if (json) stdout(io, { uninstalled: true, preservedPaths });
    else stdout(io, "uninstalled");
    return 0;
  } catch (error: unknown) {
    await uninstallLock.release().catch(() => undefined);
    throw error;
  }
}

// Bug cause: when Core failed to start, Supervisor had written the reason into status, but the CLI's wait failure reported only
// "Timed out waiting for Server ready", so the 3.16.2 remote-timeout ticket could not find why Core would not start.
// on failure, append the state and lastExitReason written by this startup; an old pre-startup snapshot must not impersonate this run's cause.
function describeStartupStatus(status: ServerStatus | null, minUpdatedAt: number): string {
  if (!status || status.updatedAt <= minUpdatedAt) return "";
  return ` (state=${status.state}${status.lastExitReason ? `, last exit: ${status.lastExitReason}` : ""})`;
}

// the appended Core reason may carry text like permission denied, ECONNREFUSED, timeout; when Desktop guesses the category by text,
// it would change the UI title from it. Carry the code explicitly per the original first sentence's category (matching Desktop's judgment before the details were appended); details are for display only.
function startupWaitError(
  message: string,
  code: "remote-connection-timeout" | "remote-connection-unknown",
): Error {
  return Object.assign(new Error(message), { code });
}

async function waitForPersistedStatus(
  layout: ReturnType<typeof resolveServerLayout>,
  expectedState: "ready" | "stopped",
  minUpdatedAt = 0,
  /** a non-empty return means the wait target has failed, the value being the error's first sentence; state details are appended by this function. */
  readEarlyFailure?: () => string | undefined,
  expectedServiceRegistered?: boolean,
  /** when this startup wrote no state, these facts serve as the failure details instead (R2 §7.1); called only on failure. */
  readFailureFacts?: () => Promise<string[]>,
): Promise<ServerStatus> {
  const describeFailureFacts = async (): Promise<string> => {
    const facts = (await readFailureFacts?.().catch(() => [])) ?? [];
    return facts.length > 0 ? ` (${facts.join("; ")})` : "";
  };
  const deadline = Date.now() + SERVER_READY_WAIT_TIMEOUT_MS;
  let lastStatus: ServerStatus | null = null;
  while (Date.now() < deadline) {
    const status = await readPersistedStatus(layout);
    if (
      status?.state === expectedState &&
      status.updatedAt > minUpdatedAt &&
      (expectedServiceRegistered === undefined ||
        status.serviceRegistered === expectedServiceRegistered)
    )
      return status;
    lastStatus = status ?? lastStatus;
    const earlyFailure = readEarlyFailure?.();
    if (earlyFailure) {
      // the final state Supervisor writes before exiting can land after this round's read; read once more before reporting.
      const detail =
        describeStartupStatus((await readPersistedStatus(layout)) ?? lastStatus, minUpdatedAt) ||
        (await describeFailureFacts());
      throw startupWaitError(
        `${earlyFailure}${detail || `; check ${layout.statusFile} for details`}`,
        "remote-connection-unknown",
      );
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  const detail = describeStartupStatus(lastStatus, minUpdatedAt) || (await describeFailureFacts());
  throw startupWaitError(
    `Timed out waiting for Server ${expectedState}${detail}`,
    "remote-connection-timeout",
  );
}

// diagnostic record for failures before Supervisor's first state write (R2 §7.1). The failed instance holds no lock and cannot write status.json;
// the record only lets the CLI that initiated serve --daemon carry error details; no state judgment reads it, and a write failure does not change the original error.
async function recordSupervisorStartupFailure(
  layout: ReturnType<typeof resolveServerLayout>,
  error: unknown,
): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).trim().slice(0, 300);
  const temporary = `${layout.supervisorStartupFailureFile}.${process.pid}.tmp`;
  try {
    await mkdir(layout.runDir, { recursive: true, mode: 0o700 });
    await writeFile(
      temporary,
      `${JSON.stringify({ pid: process.pid, version: SPARK_VERSION, at: Date.now(), message })}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    await rename(temporary, layout.supervisorStartupFailureFile);
  } catch {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}

/** reads failure records at-or-after since; records left from before this startup must not impersonate this run's cause. */
async function readSupervisorStartupFailure(
  layout: ReturnType<typeof resolveServerLayout>,
  since: number,
): Promise<string | undefined> {
  try {
    const record = JSON.parse(await readFile(layout.supervisorStartupFailureFile, "utf8")) as {
      at?: unknown;
      message?: unknown;
    };
    if (typeof record.at !== "number" || record.at < since) return undefined;
    return typeof record.message === "string" && record.message.trim()
      ? record.message.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

// the reused Supervisor is already running and control is its live state; status.json may be a ready snapshot left by an old Supervisor
// (its port long dead) and cannot serve as the readiness basis for reuse.
async function waitForControlReady(
  layout: ReturnType<typeof resolveServerLayout>,
): Promise<ServerStatus> {
  const deadline = Date.now() + SERVER_READY_WAIT_TIMEOUT_MS;
  let lastStatus: ServerStatus | null = null;
  while (Date.now() < deadline) {
    const status = await readControlStatus(layout, 500);
    if (status?.state === "ready") return status;
    lastStatus = status ?? lastStatus;
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  // the reused Supervisor is running, so control returns its current state - no startup-baseline filtering needed.
  throw startupWaitError(
    `Timed out waiting for Server ready${describeStartupStatus(lastStatus, 0)}`,
    "remote-connection-timeout",
  );
}

async function waitForSupervisorReady(supervisor: {
  status: () => ServerStatus;
}): Promise<ServerStatus> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const status = supervisor.status();
    if (status.state === "ready") return status;
    if (status.state === "crash-loop-stopped")
      throw new Error("Server Core entered crash-loop-stopped");
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for Server Core ready");
}

async function readControlStatus(
  layout: ReturnType<typeof resolveServerLayout>,
  timeoutMs: number,
): Promise<ServerStatus | null> {
  try {
    const result = await requestControl(layout.controlEndpoint, { command: "status" }, timeoutMs);
    return serverStatusSchema.parse(result);
  } catch {
    return null;
  }
}

async function delegateLegacyCli(argv: readonly string[], io: CliIO): Promise<number> {
  const candidate =
    process.env.SPARK_LEGACY_CLI_ENTRY?.trim() ||
    join(dirname(fileURLToPath(import.meta.url)), "spark.cjs");
  try {
    await access(candidate);
  } catch {
    stdout(io, argv.length ? `Unknown command: ${argv[0]}` : "Spark TUI");
    return argv.length ? 1 : 0;
  }
  const child = fork(candidate, [...argv], { stdio: "inherit" });
  return await new Promise<number>((resolve) => child.once("exit", (code) => resolve(code ?? 1)));
}
