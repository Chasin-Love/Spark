import { createAgentStderrTail } from "#src/spark-agent/agentStderrCollector.js";
import { SPARK_PREINSTALLED_TOOLS_AVAILABLE_ENV } from "@spark/shared/preinstalled-tools";
import { spawnWindowsRuntimeHost } from "#src/windows-runtime-host/index.js";
import { localRuntimeNetworkCapture } from "#src/spark-agent/localRuntimeNetworkCapture.js";
import { resolveSparkAgentSpawnCwd } from "#src/spark-agent/sparkAgentSpawnCwd.js";
import type { SparkAgentStorageStartupSnapshot } from "#src/spark-agent/sparkAgent.js";
/* eslint-disable max-lines -- sparkAgentProcessManager centrally maintains agent child-process startup, reuse, timeout reclaim and runtime identity; splitting would widen the process-lifecycle state sync surface*/
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { Emitter } from "@spark/rpc";
import { GEN_UI_OUTPUT_DIRECTORY, GEN_UI_OUTPUT_ROOT_ENV } from "@spark/shared/node";
import { getAppConfigDir, getSparkDataRootDir } from "#src/paths.js";
import {
  parseSparkProcessDiagnostic,
  SPARK_AGENT_LIFECYCLE_LOG_MARKER,
  SPARK_PROCESS_DIAGNOSTIC_NAME_MAX_CHARS,
  SPARK_PROCESS_DIAGNOSTIC_MESSAGE_MAX_CHARS,
  SPARK_PROCESS_DIAGNOSTIC_STACK_MAX_CHARS,
} from "@spark/shared/process-diagnostic";
import {
  classifyAgentProcessExitCause,
  redactAgentDiagnosticSecrets,
  type AgentProcessExitCause,
} from "@spark/shared/agent-crash-diagnostic";
import {
  SPARK_AGENT_RUNTIME,
  SPARK_AGENT_PROVIDER,
  SPARK_RUNTIME_ENV_KEY,
  resolveWorkspaceKey,
  resolveSparkRuntimeEnv,
  sanitizeSparkRuntimeEnv,
} from "@spark/shared";
import {
  findSparkAgentRuntimeBinary,
  findSparkAgentRuntimeNodeBundle,
} from "../runtime-tools/providerRuntimeResolver.js";
import { isEffectiveDevelopmentNodeEnv } from "#src/runtime-tools/nodeEnv.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { ZCodeProtocolClient } from "./zcodeProtocolClient.js";
import { SparkStdioTransport } from "./zcodeStdioTransport.js";
import { readSparkStdioTapDevState } from "./zcodeStdioTapDevConfig.js";
import type { SparkAgentPresentationSurface } from "./sparkAgentPresentationSurface.js";
import { shouldSpawnInDetachedProcessGroup } from "../process/processTreeTerminator.js";
import type { RuntimeProcessLifecycleReporter } from "../process/runtimeProcessLifecycle.js";
import { buildAgentWorkspaceIdentityEnv } from "../runtime-tools/agentProxyEnv.js";

export interface SparkAgentCommand {
  /** The storage-only Worker entry of the local companion CLI bundle; remote/custom commands do not infer capabilities. */
  storagePreparationEntry?: string;
  /** The Agent of this deployment supports a startup notification before migration; old custom commands keep the original protocol. */
  supportsStorageStartup?: boolean;
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
}

export interface SparkAgentCommandResolverContext {
  presentationSurface?: SparkAgentPresentationSurface;
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceKey: string;
}

export type SparkAgentCommandResolver = (
  context: SparkAgentCommandResolverContext,
) => Promise<SparkAgentCommand | null> | SparkAgentCommand | null;

type RuntimeWorkspace = { workspacePath: string; workspaceIdentity?: string };
const SHARED_TASK_RUNTIME_KEY = "shared-local-tasks";
interface RuntimeBinding {
  workspace: RuntimeWorkspace;
  processKey: string;
}

export interface SparkAgentProcessManagerOptions {
  /** Host project facts decide the first allocation; a running binding does not change when the project moves. */
  useSharedTaskRuntime?: (workspace: RuntimeWorkspace) => Promise<boolean>;

  commandResolver?: SparkAgentCommandResolver;
  presentationSurface?: SparkAgentPresentationSurface;
  requestTimeoutMs?: number;
  processLifecycleReporter?: RuntimeProcessLifecycleReporter;
  /**
   * Process lane identifier. Different lanes of the same workspace each use an independent manager instance; the lane is written into
   * runtimeIdentity and the spawn/exit logs, to tell them apart when troubleshooting.
   * Defaults to the chat main lane, which appends no marker.
   */
  lane?: string;
  /**
   * Idle reclaim threshold: when no request is in flight on the connection for longer than this, the whole process tree is reclaimed,
   * and the next getClient transparently starts it again. Used only by control-plane lanes such as mcp-status that are "probed on demand and keep MCP child processes
   * in-process"; chat / plugin default to no reclaim.
   */
  idleTimeoutMs?: number;
  /**
   * Used only when the default process cwd equals the target workspace and that directory is unavailable.
   * The business workspacePath/workspaceKey do not change with the cwd fallback.
   */
  spawnFallbackCwd?: string;
  /**
   * Extra environment variables resolved before each spawn of the agent child process (merged after process.env and before the workspace variables).
   * Used to inject settings-page configuration such as the proxy into the child process; read at spawn time, so naturally "takes effect on the next start".
   *
   * context carries the workspace identity triple for this spawn (workspacePath/workspaceIdentity/workspaceKey).
   * Helper lifecycle no longer reclaims or restarts an existing Agent.
   */
  resolveSpawnEnv?: (context: {
    workspacePath: string;
    workspaceIdentity?: string;
    workspaceKey: string;
  }) => Promise<Record<string, string | undefined>> | Record<string, string | undefined>;
  /**
   * An optional external spawn admission hook. The default CUA assembly no longer injects a Helper recovery gate,
   * so the Helper lifecycle neither blocks nor indirectly restarts the Agent; this generic hook is kept for other product policies.
   */
  waitForSpawnAdmission?: (context: {
    workspacePath: string;
    workspaceIdentity?: string;
    workspaceKey: string;
    signal?: AbortSignal;
  }) => Promise<void> | void;
}

interface ManagedSparkAgentProcess {
  client: ZCodeProtocolClient;
  child: ChildProcessWithoutNullStreams;
  runtimePid: number | undefined;
  cleanupPromise?: Promise<void>;
  exitDiagnosticsCompleted: Promise<void>;
  exited: boolean;
  firstCleanupReason?: AgentProcessCleanupReason;
  idleTimer?: ReturnType<typeof setTimeout>;
  readyAt?: number;
  readyReported: boolean;
  runtimeIdentity: SparkAgentRuntimeIdentity;
  runtimeInstanceId: string;
  spawned: boolean;
  startedAt: number;
  terminationIntent?: AgentProcessTerminationIntent;
  workspace: {
    workspacePath: string;
    workspaceIdentity?: string;
  };
}

type AgentProcessCleanupReason =
  | "idle-timeout"
  | "idle-timeout-retry"
  | "manager-dispose"
  | "manager-dispose-retry"
  | "protocol-close"
  | "request-timeout"
  | "workspace-dispose"
  | "workspace-dispose-retry";

interface AgentProcessTerminationIntent {
  kind: "expected" | "watchdog_recycle";
  reason: Exclude<AgentProcessCleanupReason, "protocol-close">;
  requestedAt: number;
}

const E2E_COVERAGE_PRELOAD_SOURCE = `
const { takeCoverage } = require("node:v8");
const { writeFileSync } = require("node:fs");
const { resolve } = require("node:path");
const coverageDirectory = process.env.NODE_V8_COVERAGE;
let coverageFlushStarted = false;
for (const signal of process.platform === "win32"
  ? ["SIGINT", "SIGTERM"]
  : ["SIGINT", "SIGTERM", "SIGHUP"]) {
  const flushCoverage = () => {
    if (coverageFlushStarted) return;
    coverageFlushStarted = true;
    if (coverageDirectory) {
      writeFileSync(
        resolve(coverageDirectory, \`coverage-signal-\${process.pid}.marker\`),
        signal,
      );
    }
    try {
      takeCoverage();
    } catch (error) {
      if (coverageDirectory) {
        writeFileSync(
          resolve(coverageDirectory, \`coverage-signal-error-\${process.pid}.txt\`),
          error instanceof Error ? error.stack || error.message : String(error),
        );
      }
    }
    if (process.listenerCount(signal) !== 1) return;
    setTimeout(() => {
      process.exit(signal === "SIGINT" ? 130 : signal === "SIGTERM" ? 143 : 129);
    }, 1000);
  };
  process.prependListener(signal, flushCoverage);
}
if (coverageDirectory) {
  writeFileSync(resolve(coverageDirectory, \`coverage-ready-\${process.pid}.marker\`), "");
}
`;

export function buildE2EAgentCoverageEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const artifactDir = env.SPARK_E2E_ARTIFACT_DIR?.trim();
  if (env.SPARK_E2E_COVERAGE !== "1" || !artifactDir) {
    return {};
  }
  const directory = resolve(artifactDir, "coverage", "raw", "cli");
  mkdirSync(directory, { recursive: true });
  const preloadPath = resolve(directory, "zcode-e2e-coverage-preload.cjs");
  // When the CLI bundle is uncompressed, parse time may exceed the E2E early-exit window, and the ordinary shutdown
  // handler receives SIGTERM before it is registered. Use a NODE_OPTIONS preload to take over the disk flush before the bundle is parsed.
  writeFileSync(preloadPath, E2E_COVERAGE_PRELOAD_SOURCE, "utf8");
  const requireOption = `--require=${JSON.stringify(preloadPath)}`;
  return {
    NODE_OPTIONS: [env.NODE_OPTIONS?.trim(), requireOption].filter(Boolean).join(" "),
    NODE_V8_COVERAGE: directory,
  };
}

/**
 * (CLI reconnect resubscribe boundary): the same workspace's agent process is rebuilt (reclaimed on timeout / the first getClient after a crash
 * starts it again). The v4 subscriptions (sessions-index/workspace-config/conversation)
 * all live in CLI process memory and become invalid when the process changes generation; subscribers receiving this event must re-send subscribe.
 */
export interface SparkAgentRuntimeRestartedEvent {
  workspaceKey: string;
  runtimeIdentity: SparkAgentRuntimeIdentity;
}

export interface SparkAgentRuntimeLifecycleEvent {
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceKey: string;
  runtimeIdentity: SparkAgentRuntimeIdentity;
  state: "available" | "unavailable";
}

/**
 * The current runtime process exited unexpectedly (not a reclaim, generation change or shutdown). Published after stderr is fully collected and the exit code is available,
 * so it comes later than the same process's unavailable; the UI uses it to explain the cause, and state close-out still follows the CLI projection.
 */
export interface SparkAgentRuntimeExitedEvent {
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceKey: string;
  runtimeIdentity: SparkAgentRuntimeIdentity;
  exitCode: number | null;
  signal: string | null;
  /** A cause whose exit code can be determined; currently only Windows 0xE0000008 (system committable memory exhausted). */
  cause?: AgentProcessExitCause;
  exitedAt: number;
}

export interface SparkAgentRuntimeIdentity {
  generation: number;
  identity: string;
  processId?: number;
  workspaceKey: string;
  /** Process lane identifier; the chat main lane defaults to empty. */
  lane?: string;
}

interface SparkAgentSpawnPreflight {
  command: string;
  args: string[];
  requestedCwd: string;
  cwd: string;
  cwdSource: "command" | "workspace" | "workspace-fallback";
  commandPathKind: "absolute" | "path-search";
  commandExists: boolean | null;
  cwdExists: boolean;
}

const serviceLog = createServiceLogger("spark-agent");

const log = (...args: unknown[]) => serviceLog.info(undefined, ...args);
const warnLog = (...args: unknown[]) => serviceLog.warn(undefined, ...args);
const errorLog = (...args: unknown[]) => serviceLog.error(undefined, ...args);

// Bare keys and credentials must be masked before cross-process diagnostics and production logs. The rules are shared with the desktop main pre-report one:
// this place used to carry its own set that did assignment replacement first, replacing the `Bearer` of `Authorization: Bearer <token>`,
// after which main could no longer recognize the token, and the token was reported to ARMS along with errorStack.
function redactAgentDiagnostic(value: string): string {
  return redactAgentDiagnosticSecrets(value);
}

const debugLog = (...args: unknown[]) => {
  if (!isEffectiveDevelopmentNodeEnv()) {
    return;
  }
  serviceLog.debug(undefined, ...args);
};

function parseArgsJson(raw: string | undefined): string[] | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  const parsed = JSON.parse(trimmed) as unknown;
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
    throw new Error("SPARK_AGENT_SERVER_ARGS_JSON must be a JSON string array");
  }
  return parsed;
}

function findUpward(relativePath: string): string | null {
  let current = process.cwd();
  while (true) {
    const candidate = join(current, relativePath);
    if (existsSync(candidate)) {
      return candidate;
    }
    const parent = dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

async function buildSparkAgentSpawnPreflight(
  command: SparkAgentCommand,
  workspacePath: string,
  spawnFallbackCwd?: string,
): Promise<SparkAgentSpawnPreflight> {
  const commandPathKind = isAbsolute(command.command) ? "absolute" : "path-search";
  const requestedCwd = command.cwd ?? workspacePath;
  const {
    cwd,
    usedFallback: shouldUseWorkspaceFallback,
    cwdExists,
  } = await resolveSparkAgentSpawnCwd({ requestedCwd, workspacePath, spawnFallbackCwd });
  return {
    command: command.command,
    args: command.args ?? [],
    requestedCwd,
    cwd,
    cwdSource: shouldUseWorkspaceFallback
      ? "workspace-fallback"
      : command.cwd === undefined
        ? "workspace"
        : "command",
    commandPathKind,
    // Node spawn's ENOENT can come from a missing command or a missing cwd.
    // The production log records the visibility of both before spawn, to avoid misjudging a lost workspace path as an auto-update dropping the binary.
    commandExists: commandPathKind === "absolute" ? existsSync(command.command) : null,
    cwdExists,
  };
}

function resolveBundledWorkspaceSparkAgentCommand(
  context: SparkAgentCommandResolverContext,
): SparkAgentCommand | null {
  const distEntrypoint = findUpward("apps/spark-cli/packages/cli/dist/spark.cjs");
  if (distEntrypoint) {
    const useBytecode =
      process.versions.electron && process.env.SPARK_DESKTOP_AGENT_BYTECODE === "1";
    const entrypoint = useBytecode
      ? join(dirname(distEntrypoint), "zcode.bytecode.cjs")
      : distEntrypoint;
    // This synchronous command resolver keeps the existing existsSync contract; an explicit experiment must not silently fall back to JS.
    if (useBytecode && !existsSync(entrypoint)) {
      throw new Error("The desktop agent bytecode entry is missing. Run pnpm build:desktop-agent:bytecode");
    }
    return {
      command: process.execPath,
      args: [entrypoint, "app-server", "--stdio"],
      // The V8 snapshots of the Worker and the Electron Node child process may differ; temporary storage preparation keeps using JS.
      storagePreparationEntry: distEntrypoint,
      cwd: context.workspacePath,
      // The desktop host runs in an Electron utility process, and process.execPath points to the Electron Helper.
      // Node run mode is explicitly enabled here, to avoid the built-in zcode-agent being started as an Electron/Chromium child process and hanging on GPU initialization.
      env: { ELECTRON_RUN_AS_NODE: "1" },
    };
  }

  const sourceEntrypoint = findUpward("apps/spark-cli/packages/cli/src/main.ts");
  const tsxEntrypoint = findUpward("node_modules/.bin/tsx");
  if (!sourceEntrypoint || !tsxEntrypoint) {
    return null;
  }
  return {
    command: tsxEntrypoint,
    args: [sourceEntrypoint, "app-server", "--stdio"],
    cwd: context.workspacePath,
  };
}

function resolveDeployedSparkAgentBinaryCommand(
  context: SparkAgentCommandResolverContext,
): SparkAgentCommand | null {
  // The old resolver recognized only the SPARK_AGENT_SERVER_COMMAND env and the monorepo source tree.
  // An SSH remote deploys the single file zcode-server.cjs to ~/.spark/server/, the host process cwd is not inside the repo,
  // and the env is not inherited by ssh exec either; even if zcode-agent is already deployed to ~/.spark/server/agents/glm/,
  // the resolver cannot find it, and the very first getClient throws "Spark agent server command is not configured".
  // Here the candidate chain of findSparkAgentRuntimeBinary is reused (including the GLM_BINARY_PATH env,
  // packagedResourcesPath, ~/.spark/server/agents/glm, bundled-agents, etc.),
  // treating the deployed native binary as the final fallback, so both remote and desktop packaged forms hit it.
  const binaryPath = findSparkAgentRuntimeBinary();
  if (!binaryPath) {
    return null;
  }
  return {
    command: binaryPath,
    args: SPARK_AGENT_RUNTIME.spawnArgs,
    cwd: context.workspacePath,
  };
}

function resolveElectronRuntimeSparkAgentCommand(
  context: SparkAgentCommandResolverContext,
): SparkAgentCommand | null {
  // Desktop packaged state: the host runs in an Electron utility process, and process.execPath points to the Electron Helper,
  // whose built-in Node runtime matches the zcode-cli target version (Electron 41 = Node 24.x).
  // Here the app's own Electron Node directly runs the spark.cjs packed into resources/glm,
  // no longer bundling a separate Node binary in the package (size drops from ~180MB to ~16MB, and the same JS serves all platforms).
  // process.versions.electron is the gate: remote SSH/WSL hosts run on the system Node and have no electron,
  // so they skip this and continue to the native binary fallback; the desktop and remote chains do not affect each other.
  if (!process.versions.electron) {
    return null;
  }
  const bundlePath = findSparkAgentRuntimeNodeBundle();
  if (!bundlePath) {
    return null;
  }
  return {
    command: process.execPath,
    args: [bundlePath, ...SPARK_AGENT_RUNTIME.spawnArgs],
    storagePreparationEntry: bundlePath,
    cwd: context.workspacePath,
    // Key: it must start in pure Node mode, otherwise the child process would be treated as an Electron/Chromium child process and hang on GPU initialization.
    env: { ELECTRON_RUN_AS_NODE: "1" },
  };
}

export function resolveDefaultSparkAgentCommand(
  context: SparkAgentCommandResolverContext,
): SparkAgentCommand | null {
  const command = process.env.SPARK_AGENT_SERVER_COMMAND?.trim();
  if (command) {
    return applyPresentationSurfaceToCommand(
      {
        command,
        args: parseArgsJson(process.env.SPARK_AGENT_SERVER_ARGS_JSON) ?? ["app-server", "--stdio"],
        cwd: process.env.SPARK_AGENT_SERVER_CWD?.trim() || context.workspacePath,
      },
      context.presentationSurface,
    );
  }

  // Order: explicit env override -> monorepo dev source/dist (dev source edits take effect immediately and are not overridden by a native binary installed remotely earlier
  // preempting a match) -> desktop packaged Electron Node runtime runs spark.cjs -> deployed native binary (remote SSH fallback).
  const bundled =
    resolveBundledWorkspaceSparkAgentCommand(context) ??
    resolveElectronRuntimeSparkAgentCommand(context);
  return applyPresentationSurfaceToCommand(
    bundled
      ? { ...bundled, supportsStorageStartup: true }
      : resolveDeployedSparkAgentBinaryCommand(context),
    context.presentationSurface,
  );
}

function applyPresentationSurfaceToCommand(
  command: SparkAgentCommand | null,
  presentationSurface: SparkAgentCommandResolverContext["presentationSurface"],
): SparkAgentCommand | null {
  if (!command || presentationSurface !== "desktop") {
    return command;
  }

  const commandArgs = command.args ?? [];
  const args: string[] = [];
  for (let index = 0; index < commandArgs.length; index += 1) {
    const arg = commandArgs[index]!;
    if (arg === "--surface") {
      const nextArg = commandArgs[index + 1];
      // Bug cause: the old logic unconditionally consumed the next token, so an orphan --surface swallowed following
      // options such as --stdio, and a custom Agent command lost its protocol startup arguments.
      // Only an explicit non-option value belongs to --surface; other options continue along the original argument chain.
      if (nextArg !== undefined && !nextArg.startsWith("-")) {
        index += 1;
      }
      continue;
    }
    if (arg.startsWith("--surface=")) {
      continue;
    }
    args.push(arg);
  }

  return {
    ...command,
    args: [...args, "--surface", "desktop"],
  };
}

export function wrapSparkAgentCommandWithStdioTapDevProxy(
  command: SparkAgentCommand,
  workspaceKey: string,
): SparkAgentCommand {
  const tapState = readSparkStdioTapDevState();
  if (!tapState.enabled) {
    return command;
  }

  const tapScript = findUpward("scripts/dev/zcode-stdio-tap.mjs");
  if (!tapScript) {
    debugLog("Spark stdio tap proxy enabled but script not found");
    return command;
  }

  // In development, raw stdio frame data is the same order of volume as the message stream and must not go into ordinary info logs.
  // Here a side-channel proxy writes to disk only when an explicit switch is on, so production builds and the default dev path are unaffected.
  return {
    supportsStorageStartup: command.supportsStorageStartup,
    command: process.execPath,
    args: [
      tapScript,
      "--workspace-key",
      workspaceKey,
      "--log-dir",
      tapState.logDir,
      "--",
      command.command,
      ...(command.args ?? []),
    ],
    cwd: command.cwd,
    env: {
      ...command.env,
      ELECTRON_RUN_AS_NODE: "1",
    },
  };
}

export class SparkAgentProcessManager {
  private readonly bindings = new Map<string, RuntimeBinding>();
  private readonly bindingFlights = new Map<string, Promise<RuntimeBinding>>();
  private readonly closing = new Map<string, Promise<void>>();
  private readonly useSharedTaskRuntime: SparkAgentProcessManagerOptions["useSharedTaskRuntime"];
  private readonly processesByWorkspaceKey = new Map<string, ManagedSparkAgentProcess>();
  private readonly ownedProcesses = new Set<ManagedSparkAgentProcess>();
  private readonly startingByWorkspaceKey = new Map<string, Promise<ZCodeProtocolClient>>();
  private readonly restartGenerationByWorkspaceKey = new Map<string, number>();
  private readonly runtimeGenerationByWorkspaceKey = new Map<string, number>();
  private readonly availableRuntimeIdentityByWorkspaceKey = new Map<string, string>();
  private readonly startAdmissionAbortControllersByWorkspaceKey = new Map<
    string,
    Set<AbortController>
  >();
  private readonly storageStartupEmitter = new Emitter<{
    workspaceKey: string;
    snapshot: SparkAgentStorageStartupSnapshot;
  }>();
  readonly onStorageStartupChanged = this.storageStartupEmitter.event;

  getStorageStartupState(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): SparkAgentStorageStartupSnapshot | null {
    const managed = this.processesByWorkspaceKey.get(this.processKey(params));
    return managed
      ? {
          generation: managed.runtimeIdentity.generation,
          state: managed.client.storageStartup.snapshot ?? null,
        }
      : null;
  }

  private readonly commandResolver: SparkAgentCommandResolver;
  private readonly presentationSurface: SparkAgentProcessManagerOptions["presentationSurface"];
  private readonly requestTimeoutMs: number | undefined;
  private readonly processLifecycleReporter: RuntimeProcessLifecycleReporter | undefined;
  private readonly resolveSpawnEnv: SparkAgentProcessManagerOptions["resolveSpawnEnv"];
  private readonly waitForSpawnAdmission: SparkAgentProcessManagerOptions["waitForSpawnAdmission"];
  private readonly spawnFallbackCwd: string | undefined;
  private readonly lane: string | undefined;
  private readonly idleTimeoutMs: number | undefined;
  private readonly runtimeRestartedEmitter = new Emitter<SparkAgentRuntimeRestartedEvent>();
  private readonly runtimeLifecycleEmitter = new Emitter<SparkAgentRuntimeLifecycleEvent>();
  private readonly runtimeExitedEmitter = new Emitter<SparkAgentRuntimeExitedEvent>();
  private disposeAllInFlight: Promise<void> | undefined;
  private disposed = false;

  /** Process generation change notice (fires when generation>1); v4 subscribers resubscribe on it, see SparkAgentRuntimeRestartedEvent. */
  readonly onRuntimeRestarted = this.runtimeRestartedEmitter.event;
  /** Available after the process has really spawned; unavailable after the current protocol client closes. */
  readonly onRuntimeLifecycle = this.runtimeLifecycleEmitter.event;
  /** The main-lane runtime exited unexpectedly; published only when terminationKind=unexpected. */
  readonly onRuntimeExited = this.runtimeExitedEmitter.event;

  constructor(options?: SparkAgentProcessManagerOptions) {
    this.useSharedTaskRuntime = options?.useSharedTaskRuntime;
    this.commandResolver = options?.commandResolver ?? resolveDefaultSparkAgentCommand;
    this.presentationSurface = options?.presentationSurface;
    this.requestTimeoutMs = options?.requestTimeoutMs;
    this.processLifecycleReporter = options?.processLifecycleReporter;
    this.resolveSpawnEnv = options?.resolveSpawnEnv;
    this.waitForSpawnAdmission = options?.waitForSpawnAdmission;
    this.spawnFallbackCwd = options?.spawnFallbackCwd;
    this.lane = options?.lane?.trim() || undefined;
    this.idleTimeoutMs =
      options?.idleTimeoutMs && options.idleTimeoutMs > 0 ? options.idleTimeoutMs : undefined;
  }

  private processKey(params: RuntimeWorkspace): string {
    return (
      this.bindings.get(resolveWorkspaceKey(params))?.processKey ?? resolveWorkspaceKey(params)
    );
  }

  private async bind(params: RuntimeWorkspace): Promise<RuntimeBinding> {
    const key = resolveWorkspaceKey(params);
    const existing = this.bindings.get(key);
    if (existing) {
      const closing = this.recoverRetiredProcess(existing.processKey);
      if (closing) {
        await closing;
        return this.bind(params);
      }
      return existing;
    }
    const pending = this.bindingFlights.get(key);
    if (pending) return pending;
    const flight = Promise.resolve().then(async () => {
      const shared = await (!params.workspaceIdentity
        ? this.useSharedTaskRuntime?.(params)
        : false);
      if (this.disposed) throw new Error("Spark agent process manager is disposed.");
      if (this.bindingFlights.get(key) !== flight)
        throw new Error("Spark agent workspace allocation was cancelled.");
      const binding = {
        workspace: {
          workspacePath: params.workspacePath,
          ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
        },
        processKey: shared ? SHARED_TASK_RUNTIME_KEY : key,
      };
      // The old process tree must be fully released before project facts can be re-read and allocated.
      const closing = this.recoverRetiredProcess(binding.processKey);
      if (closing) {
        await closing;
        return binding;
      }
      this.bindings.set(key, binding);
      return binding;
    });
    this.bindingFlights.set(key, flight);
    let binding: RuntimeBinding;
    try {
      binding = await flight;
    } finally {
      if (this.bindingFlights.get(key) === flight) this.bindingFlights.delete(key);
    }
    return this.bindings.has(key) ? binding : this.bind(params);
  }

  isSharedRuntime(params: RuntimeWorkspace): boolean {
    return this.processKey(params) === SHARED_TASK_RUNTIME_KEY;
  }

  getRuntimeWorkspaces(params: RuntimeWorkspace): RuntimeWorkspace[] {
    const key = this.processKey(params);
    return [...this.bindings.values()]
      .filter((entry) => entry.processKey === key)
      .map((entry) => entry.workspace);
  }

  private publishAvailable(managed: ManagedSparkAgentProcess, binding: RuntimeBinding): void {
    if (!managed.spawned || managed.exited || managed.client.isDisposed) return;
    const workspaceKey = resolveWorkspaceKey(binding.workspace);
    if (
      this.availableRuntimeIdentityByWorkspaceKey.get(workspaceKey) ===
      managed.runtimeIdentity.identity
    )
      return;
    this.availableRuntimeIdentityByWorkspaceKey.set(workspaceKey, managed.runtimeIdentity.identity);
    const runtimeIdentity = { ...managed.runtimeIdentity, workspaceKey };
    // A workspace newly joining a shared process must also receive available, for the passive index subscription to connect.
    this.runtimeLifecycleEmitter.fire({
      ...binding.workspace,
      workspaceKey,
      runtimeIdentity,
      state: "available",
    });
    if (runtimeIdentity.generation > 1)
      this.runtimeRestartedEmitter.fire({ workspaceKey, runtimeIdentity });
  }

  private reportProcessLifecycle(
    callback: (reporter: RuntimeProcessLifecycleReporter) => void,
  ): void {
    const reporter = this.processLifecycleReporter;
    if (!reporter) {
      return;
    }

    try {
      callback(reporter);
    } catch (error) {
      // Process lifecycle reporting is side-channel observation; a transient failure must not block agent startup or reclaim.
      warnLog("Spark agent process lifecycle reporter failed", error);
    }
  }

  private clearIdleTimer(managed: ManagedSparkAgentProcess): void {
    if (managed.idleTimer) {
      clearTimeout(managed.idleTimer);
      delete managed.idleTimer;
    }
  }

  /**
   * Idle reclaim: reset the timer each time in-flight requests drop to zero; when it fires, if there is still no request in flight and the process is still the current active instance,
   * proactively reclaim the whole process tree (including MCP child processes under it). Attributed as expected/idle-timeout,
   * so monitoring does not treat it as a crash. If a new request is in flight when it fires, do nothing and wait for the next drop to zero to restart the timer.
   */
  private scheduleIdleReclaim(workspaceKey: string, managed: ManagedSparkAgentProcess): void {
    if (!this.idleTimeoutMs || this.disposed || managed.exited) {
      return;
    }
    this.clearIdleTimer(managed);
    const timer = setTimeout(() => {
      delete managed.idleTimer;
      if (this.disposed || managed.exited) {
        return;
      }
      if (this.processesByWorkspaceKey.get(workspaceKey) !== managed) {
        return;
      }
      // The old startup request of a custom Agent may settle first and then continue database preparation; no in-flight RPC does not mean the migration is idle.
      if (
        managed.client.pendingOperationRequestCount > 0 ||
        managed.client.storageStartup.isWaiting
      ) {
        return;
      }
      log("Spark agent process idle timeout; reclaiming", {
        workspaceKey,
        pid: managed.runtimePid,
        runtimeIdentity: managed.runtimeIdentity.identity,
        idleTimeoutMs: this.idleTimeoutMs,
      });
      this.processesByWorkspaceKey.delete(workspaceKey);
      this.reportRuntimeUnavailable(managed);
      void this.cleanupManagedProcessWithRetry(
        managed,
        "idle-timeout",
        "idle-timeout-retry",
        "idle timeout",
      ).catch(() => undefined);
    }, this.idleTimeoutMs);
    // The idle timer must not pin the host process in the event loop.
    timer.unref?.();
    managed.idleTimer = timer;
  }

  private recordTerminationIntent(
    managed: ManagedSparkAgentProcess,
    reason: AgentProcessCleanupReason,
  ): void {
    if (managed.firstCleanupReason) {
      return;
    }
    managed.firstCleanupReason = reason;
    if (reason === "protocol-close") {
      return;
    }
    // A protocol close may be the result of an Agent crash; only a reclaim initiated by the Host
    // may establish exit intent. The first cleanup reason is the root-cause fact, and later idempotent reclaims such as app quit must not
    // rewrite an abnormal protocol close that already happened into expected.
    managed.terminationIntent = {
      kind: reason === "request-timeout" ? "watchdog_recycle" : "expected",
      reason,
      requestedAt: Date.now(),
    };
  }

  private reportRuntimeUnavailable(managed: ManagedSparkAgentProcess): void {
    for (const binding of this.bindings.values()) {
      if (binding.processKey !== managed.runtimeIdentity.workspaceKey) continue;
      const workspaceKey = resolveWorkspaceKey(binding.workspace);
      if (
        this.availableRuntimeIdentityByWorkspaceKey.get(workspaceKey) !==
        managed.runtimeIdentity.identity
      )
        continue;
      this.availableRuntimeIdentityByWorkspaceKey.delete(workspaceKey);
      this.runtimeLifecycleEmitter.fire({
        ...binding.workspace,
        workspaceKey,
        runtimeIdentity: { ...managed.runtimeIdentity, workspaceKey },
        state: "unavailable",
      });
    }
  }

  private reportRuntimeExited(
    managed: ManagedSparkAgentProcess,
    exit: { code: number | null; signal: string | null; endedAt: number },
  ): void {
    const cause = classifyAgentProcessExitCause(exit.code);
    for (const binding of this.bindings.values()) {
      if (binding.processKey !== managed.runtimeIdentity.workspaceKey) continue;
      const workspaceKey = resolveWorkspaceKey(binding.workspace);
      this.runtimeExitedEmitter.fire({
        ...binding.workspace,
        workspaceKey,
        runtimeIdentity: { ...managed.runtimeIdentity, workspaceKey },
        exitCode: exit.code,
        signal: exit.signal,
        ...(cause ? { cause } : {}),
        exitedAt: exit.endedAt,
      });
    }
  }

  private reportRuntimeReady(managed: ManagedSparkAgentProcess): void {
    if (
      !managed.spawned ||
      managed.exited ||
      managed.readyReported ||
      managed.readyAt == null ||
      typeof managed.runtimePid !== "number"
    ) {
      return;
    }
    managed.readyReported = true;
    this.reportProcessLifecycle((reporter) =>
      reporter.onReady?.({
        pid: managed.runtimePid!,
        provider: SPARK_AGENT_PROVIDER,
        ...(this.lane ? { lane: this.lane } : {}),
        workspacePath: managed.workspace.workspacePath,
        readyAt: managed.readyAt!,
        startupDurationMs: Math.max(0, managed.readyAt! - managed.startedAt),
        runtimeGeneration: managed.runtimeIdentity.generation,
        runtimeInstanceId: managed.runtimeInstanceId,
      }),
    );
  }

  private cleanupManagedProcess(
    managed: ManagedSparkAgentProcess,
    reason: AgentProcessCleanupReason,
    options: { reportError?: boolean; deadlineAtMs?: number } = {},
  ): Promise<void> {
    this.recordTerminationIntent(managed, reason);
    this.clearIdleTimer(managed);
    if (managed.cleanupPromise) {
      return managed.cleanupPromise;
    }

    // A protocol close only means the client can no longer be reused; it does not mean the corresponding
    // OS process has exited. Binding the reclaim Promise to the managed process lets timeout, restart and
    // app quit share the same idempotent reclaim, and the Host does not lose ownership of a retired process.
    let cleanupCompleted = false;
    const cleanupPromise = managed.client
      .disposeAndWait({ deadlineAtMs: options.deadlineAtMs })
      .then(async () => {
        // The process-tree reclaim may return before the asynchronous exit listener; it must wait for stderr/exit events to finish,
        // otherwise the Host would release ownership early and the closing caller would not see the last diagnostic.
        // The OS query may come before the Node exit callback; the diagnostic must also obey the same close budget,
        // and must not wait unbounded after tree cleanup ends. On timeout ownership is kept, and the next request can re-verify.
        let exitDeadlineTimer: ReturnType<typeof setTimeout> | undefined;
        try {
          await (options.deadlineAtMs === undefined
            ? managed.exitDiagnosticsCompleted
            : Promise.race([
                managed.exitDiagnosticsCompleted,
                new Promise<never>((_, reject) => {
                  exitDeadlineTimer = setTimeout(
                    () => reject(new Error("runtime process exit diagnostics incomplete")),
                    Math.max(options.deadlineAtMs! - Date.now(), 0),
                  );
                }),
              ]));
        } finally {
          if (exitDeadlineTimer) clearTimeout(exitDeadlineTimer);
        }
        cleanupCompleted = true;
        log("Spark agent process cleanup completed", {
          workspaceKey: managed.runtimeIdentity.workspaceKey,
          pid: managed.runtimePid,
          runtimeIdentity: managed.runtimeIdentity.identity,
          reason,
        });
      })
      .finally(() => {
        if (managed.cleanupPromise === cleanupPromise) {
          delete managed.cleanupPromise;
        }
        if (cleanupCompleted) {
          this.ownedProcesses.delete(managed);
        }
      });
    managed.cleanupPromise = cleanupPromise;
    // Bug cause: when dispose races with retry orchestration, a rejection may be judged an
    // unhandledRejection before the caller's await attaches (vitest counts it as a run-level failure, and in production it is equivalent to an unhandled rejection). The catch must be
    // attached unconditionally at the creation point: with reportError:false (retry path) it is swallowed silently, and the unified report is done by the await/catch of
    // cleanupManagedProcessWithRetry, so the alert semantics are unchanged.
    void cleanupPromise.catch((error) => {
      if (options.reportError === false) {
        return;
      }
      errorLog("Spark agent process cleanup failed", {
        workspaceKey: managed.runtimeIdentity.workspaceKey,
        pid: managed.runtimePid,
        runtimeIdentity: managed.runtimeIdentity.identity,
        reason,
        error,
      });
    });
    return cleanupPromise;
  }

  private async cleanupManagedProcessForShutdown(managed: ManagedSparkAgentProcess): Promise<void> {
    await this.cleanupManagedProcessWithRetry(
      managed,
      "manager-dispose",
      "manager-dispose-retry",
      "manager dispose",
    );
  }

  private cleanupManagedProcessWithRetry(
    managed: ManagedSparkAgentProcess,
    reason: AgentProcessCleanupReason,
    retryReason: AgentProcessCleanupReason,
    retryScope: string,
  ): Promise<void> {
    const processKey = managed.runtimeIdentity.workspaceKey;
    const existing = this.closing.get(processKey);
    if (existing) return existing;
    // Register the barrier before termination triggers the synchronous close callback, to avoid a duplicate reclaim or concurrently starting a second process tree.
    const flight = Promise.resolve()
      .then(() =>
        this.performCleanupManagedProcessWithRetry(managed, reason, retryReason, retryScope),
      )
      .then(() => {
        if (this.closing.get(processKey) !== flight) return;
        for (const [key, binding] of this.bindings) {
          if (binding.processKey === processKey) this.bindings.delete(key);
        }
      })
      .finally(() => {
        // A Promise of failed cleanup must not permanently block an ordinary reconnect. Ownership of the old tree is kept by ownedProcesses;
        // the next active request re-verifies, and only after cleanup is confirmed complete is the binding released and a new tree started.
        if (this.closing.get(processKey) === flight) this.closing.delete(processKey);
      });
    this.closing.set(processKey, flight);
    return flight;
  }

  private recoverRetiredProcess(processKey: string): Promise<void> | undefined {
    const closing = this.closing.get(processKey);
    if (closing) return closing;
    const active = this.processesByWorkspaceKey.get(processKey);
    const retired = [...this.ownedProcesses].find(
      (managed) =>
        managed.runtimeIdentity.workspaceKey === processKey &&
        (managed !== active || managed.client.isDisposed || managed.exited),
    );
    return retired
      ? this.cleanupManagedProcessWithRetry(
          retired,
          "protocol-close",
          "protocol-close",
          "connection recovery",
        )
      : undefined;
  }

  private async performCleanupManagedProcessWithRetry(
    managed: ManagedSparkAgentProcess,
    reason: AgentProcessCleanupReason,
    retryReason: AgentProcessCleanupReason,
    retryScope: string,
  ): Promise<void> {
    // The same close and its retry share one budget; only the new request of an ordinary reconnect gets a fresh budget.
    const deadlineAtMs = process.platform === "win32" ? Date.now() + 3_250 : undefined;
    try {
      // The process tree/exit observation of the first cleanup may be only an intermediate state; when the retry succeeds,
      // the first rejection should not be escalated early into a production error alert. A final failure is still reported once, uniformly, by this method.
      await this.cleanupManagedProcess(managed, reason, { reportError: false, deadlineAtMs });
    } catch (firstError) {
      // Windows process table queries/exit events may briefly lag, and the first cleanup may falsely report root
      // leftovers. Retry once within the same budget, keeping the old member identity and re-verifying; real leftovers or
      // an inability to verify still throw an error, keep ownership, and leave it to the next active request to handle again.
      const cleanupError = firstError as NodeJS.ErrnoException;
      warnLog(`Spark agent process cleanup retrying during ${retryScope}`, {
        workspaceKey: managed.runtimeIdentity.workspaceKey,
        pid: managed.runtimePid,
        runtimeIdentity: managed.runtimeIdentity.identity,
        cleanupStage: reason,
        errorName: firstError instanceof Error ? firstError.name || "Error" : "UnknownError",
        ...(typeof cleanupError.code === "string" ? { errorCode: cleanupError.code } : {}),
        error: firstError,
      });
      try {
        await this.cleanupManagedProcess(managed, retryReason, {
          reportError: false,
          deadlineAtMs,
        });
      } catch (finalError) {
        errorLog("Spark agent process cleanup failed", {
          workspaceKey: managed.runtimeIdentity.workspaceKey,
          pid: managed.runtimePid,
          runtimeIdentity: managed.runtimeIdentity.identity,
          reason: retryReason,
          retryScope,
          error: finalError,
        });
        throw finalError;
      }
    }
  }

  async getClient(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<ZCodeProtocolClient> {
    if (this.disposed) {
      throw new Error("Spark agent process manager is disposed.");
    }
    const binding = await this.bind(params);
    const workspaceKey = binding.processKey;
    const closing = this.recoverRetiredProcess(workspaceKey);
    if (closing) {
      await closing;
      return this.getClient(params);
    }
    if (this.bindings.get(resolveWorkspaceKey(params)) !== binding) return this.getClient(params);
    const existing = this.processesByWorkspaceKey.get(workspaceKey);
    if (existing && !existing.child.killed && !existing.client.isDisposed) {
      this.publishAvailable(existing, binding);
      return existing.client;
    }

    const starting = this.startingByWorkspaceKey.get(workspaceKey);
    if (starting) {
      const waitStartedAt = Date.now();
      log("Spark agent process start already in progress", {
        workspaceKey,
      });
      const client = await starting;
      log("Spark agent process start wait completed", {
        workspaceKey,
        durationMs: Date.now() - waitStartedAt,
      });
      const managed = this.processesByWorkspaceKey.get(workspaceKey);
      if (managed) this.publishAvailable(managed, binding);
      return client;
    }

    // Now that agent startup is moved earlier, host warmup and the UI's first readWorkspacePresentation/sendPrompt
    // may enter getClient at the same time. Here in-progress startup promises are converged by workspaceKey, to avoid spawning twice for the same workspace.
    const startGeneration = this.restartGenerationByWorkspaceKey.get(workspaceKey) ?? 0;
    const admissionAbortController = new AbortController();
    let controllers = this.startAdmissionAbortControllersByWorkspaceKey.get(workspaceKey);
    if (!controllers) {
      controllers = new Set<AbortController>();
      this.startAdmissionAbortControllersByWorkspaceKey.set(workspaceKey, controllers);
    }
    controllers.add(admissionAbortController);
    const startPromise = this.startClient(
      workspaceKey === SHARED_TASK_RUNTIME_KEY ? { workspacePath: getSparkDataRootDir() } : params,
      workspaceKey,
      startGeneration,
      admissionAbortController.signal,
    );
    this.startingByWorkspaceKey.set(workspaceKey, startPromise);
    try {
      return await startPromise;
    } catch (error) {
      if (
        !this.processesByWorkspaceKey.has(workspaceKey) &&
        ![...this.ownedProcesses].some(
          (managed) => managed.runtimeIdentity.workspaceKey === workspaceKey,
        )
      ) {
        for (const [key, route] of this.bindings)
          if (route.processKey === workspaceKey) this.bindings.delete(key);
      }
      throw error;
    } finally {
      controllers.delete(admissionAbortController);
      if (controllers.size === 0) {
        this.startAdmissionAbortControllersByWorkspaceKey.delete(workspaceKey);
      }
      if (this.startingByWorkspaceKey.get(workspaceKey) === startPromise) {
        this.startingByWorkspaceKey.delete(workspaceKey);
      }
    }
  }

  /**
   * Reads only an already-registered runtime client; a passive observer uses this entry to avoid getClient's implicit spawn.
   */
  getExistingClient(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): ZCodeProtocolClient | undefined {
    const managed = this.processesByWorkspaceKey.get(this.processKey(params));
    return managed && !managed.child.killed && !managed.client.isDisposed
      ? managed.client
      : undefined;
  }

  /** Resource manager: the managed runtimes still alive (pid + workspace + client) */
  listManagedProcesses(): Array<{
    pid: number;
    workspacePath: string;
    workspaceIdentity?: string;
    lane?: string;
    client: ZCodeProtocolClient;
  }> {
    const result: Array<{
      pid: number;
      workspacePath: string;
      workspaceIdentity?: string;
      lane?: string;
      client: ZCodeProtocolClient;
    }> = [];
    for (const managed of this.processesByWorkspaceKey.values()) {
      if (managed.exited || managed.child.killed || typeof managed.runtimePid !== "number")
        continue;
      result.push({
        pid: managed.runtimePid,
        workspacePath: managed.workspace.workspacePath,
        ...(managed.workspace.workspaceIdentity
          ? { workspaceIdentity: managed.workspace.workspaceIdentity }
          : {}),
        ...(this.lane ? { lane: this.lane } : {}),
        client: managed.client,
      });
    }
    return result;
  }

  /** Called after the Agent service first passes the provider/model gate; reported only once per runtime. */
  markReady(
    params: { workspacePath: string; workspaceIdentity?: string },
    client: ZCodeProtocolClient,
  ): void {
    const managed = this.processesByWorkspaceKey.get(this.processKey(params));
    if (!managed || managed.client !== client || managed.readyAt != null || managed.exited) {
      return;
    }
    managed.readyAt = Date.now();
    // getClient may return earlier than the ChildProcess's asynchronous spawn event, and may also be
    // replaced by a new runtime during an await. Mark ready only the process that returned this entry, and the spawn callback guarantees the start -> ready order.
    this.reportRuntimeReady(managed);
  }

  private async startClient(
    params: {
      workspacePath: string;
      workspaceIdentity?: string;
    },
    workspaceKey: string,
    startGeneration: number,
    admissionSignal: AbortSignal,
  ): Promise<ZCodeProtocolClient> {
    const startStartedAt = Date.now();
    const resolveCommandStartedAt = Date.now();
    const command = await this.commandResolver({
      ...params,
      ...(this.presentationSurface ? { presentationSurface: this.presentationSurface } : {}),
      workspaceKey,
    });
    const resolveCommandDurationMs = Date.now() - resolveCommandStartedAt;
    if (!command) {
      throw new Error(
        "Spark agent server command is not configured. Set SPARK_AGENT_SERVER_COMMAND before integration.",
      );
    }
    if (admissionSignal.aborted) {
      throw admissionSignal.reason ?? new Error("Spark agent process start was cancelled.");
    }
    const effectiveCommand = wrapSparkAgentCommandWithStdioTapDevProxy(command, workspaceKey);
    log("Spark agent command resolved", {
      workspaceKey,
      command: command.command,
      effectiveCommand: effectiveCommand.command,
      resolveCommandDurationMs,
    });

    // Helper recovery may begin while the command resolves; wait once first, to make sure env resolution uses
    // the post-recovery broker credentials rather than carrying old state across the spawn boundary.
    await this.waitForSpawnAdmission?.({ ...params, workspaceKey, signal: admissionSignal });

    // Runtime env such as the settings-page proxy is merged after process.env (overriding inherited same-name shell variables),
    // but command.env (deployment-specific) still keeps the highest priority.
    const spawnEnv = (await this.resolveSpawnEnv?.({ ...params, workspaceKey })) ?? {};
    if (this.disposed) {
      // While the app is closing, an in-progress warmup may have just finished the command/env resolve.
      // Continuing to spawn at that point would bypass the disposeAllAndWait snapshot and recreate an agent process nobody manages.
      throw new Error("Spark agent process manager is disposed.");
    }
    if ((this.restartGenerationByWorkspaceKey.get(workspaceKey) ?? 0) !== startGeneration) {
      // Switching model restarts a single workspace. If an old startup request resumes only after the restart,
      // it must not keep spawning and write back into the process pool, otherwise the new configuration would be overwritten by the old agent.
      throw new Error("Spark agent process start was cancelled.");
    }
    // The cwd probe also yields the event loop, so it must be placed before the final admission and the destroy/generation checks.
    const spawnPreflight = await buildSparkAgentSpawnPreflight(
      effectiveCommand,
      params.workspacePath,
      this.spawnFallbackCwd,
    );
    admissionSignal.throwIfAborted();
    // env resolve itself is asynchronous, and the recovery barrier may close again during that time; before spawn we must
    // wait again and re-check the generation, and cannot rely only on the first admission.
    await this.waitForSpawnAdmission?.({ ...params, workspaceKey, signal: admissionSignal });
    if (this.disposed) {
      throw new Error("Spark agent process manager is disposed.");
    }
    if ((this.restartGenerationByWorkspaceKey.get(workspaceKey) ?? 0) !== startGeneration) {
      throw new Error("Spark agent process start was cancelled.");
    }
    // When the app starts as a local dev build, let the agent child process also carry SPARK_RUNTIME_ENV=development;
    // NODE_ENV is no longer passed, to avoid user shell/runtime variables affecting the Spark run mode or leaking to the Bash tool.
    const runtimeEnv = resolveSparkRuntimeEnv(process.env);
    log("Spark agent spawn preflight", {
      workspaceKey,
      spawnPreflight,
    });
    const spawnRequestedAt = Date.now();
    const childEnv = {
      ...sanitizeSparkRuntimeEnv(process.env),
      [SPARK_RUNTIME_ENV_KEY]: runtimeEnv,
      ...spawnEnv,
      ...effectiveCommand.env,
      // The management entry is decided by the executing Host, and must not inherit desktop hints from the shell or deployment command to the remote.
      [SPARK_PREINSTALLED_TOOLS_AVAILABLE_ENV]: spawnEnv[SPARK_PREINSTALLED_TOOLS_AVAILABLE_ENV],
      ...(spawnEnv[SPARK_PREINSTALLED_TOOLS_AVAILABLE_ENV] ? { PATH: spawnEnv.PATH } : {}),
      // The generated-file root directory is decided solely by the executing Host, so the Agent's writes and the Host's read authorization agree.
      [GEN_UI_OUTPUT_ROOT_ENV]: join(getAppConfigDir(), GEN_UI_OUTPUT_DIRECTORY),
      // Identity/isolation semantics use workspaceIdentity; cwd continues to use workspacePath.
      ...buildAgentWorkspaceIdentityEnv(params.workspaceIdentity),
      ...buildE2EAgentCoverageEnv(),
    };
    const windowsRuntime =
      process.platform === "win32"
        ? await spawnWindowsRuntimeHost({
            command: effectiveCommand.command,
            args: spawnPreflight.args,
            cwd: spawnPreflight.cwd,
            env: childEnv,
            signal: admissionSignal,
          })
        : undefined;
    const child =
      windowsRuntime?.child ??
      spawn(effectiveCommand.command, spawnPreflight.args, {
        cwd: spawnPreflight.cwd,
        detached: shouldSpawnInDetachedProcessGroup(),
        env: childEnv,
        stdio: ["pipe", "pipe", "pipe"],
      });
    let runtimePid = windowsRuntime ? undefined : child.pid;
    const startedAt = Date.now();
    const stderrTail = createAgentStderrTail();
    const transport = new SparkStdioTransport(child, {
      windowsRuntime,
      onStderrLine: (line) => {
        const nativeMarker = "[windows-runtime-host:exit] ";
        if (windowsRuntime && line.startsWith(nativeMarker) && line.length <= 1024) {
          try {
            const value: unknown = JSON.parse(line.slice(nativeMarker.length));
            if (value && typeof value === "object" && !Array.isArray(value)) {
              const fields = value as Record<string, unknown>;
              const numeric = ["hostPid", "helperPid", "runtimePid", "win32Error"];
              const boolean = ["running", "rootExited", "forced", "jobEmpty"];
              if (
                numeric.every(
                  (key) =>
                    typeof fields[key] === "number" &&
                    Number.isInteger(fields[key]) &&
                    fields[key] >= 0 &&
                    fields[key] <= 0xffffffff,
                ) &&
                boolean.every((key) => typeof fields[key] === "boolean") &&
                [
                  "none",
                  "control_lost",
                  "parent_exited",
                  "root_exited",
                  "start_cancelled",
                  "start_timeout",
                  "close_grace_elapsed",
                ].includes(fields.reason as string) &&
                [
                  "none",
                  "arguments",
                  "parent_handle",
                  "control_pipe",
                  "control_owner",
                  "create_job",
                  "configure_job",
                  "stdio_handles",
                  "handle_list",
                  "inherit_list",
                  "job_attribute",
                  "create_cli",
                  "verify_job",
                  "resume_cli",
                  "root_exit_status",
                  "terminate_job",
                  "query_job",
                  "control_write",
                  "control_peek",
                  "control_read",
                  "control_frame",
                  "open_previous_job",
                  "previous_job_membership",
                ].includes(fields.stage as string)
              ) {
                // Reason: the helper and the CLI share stderr, so the JSON body must not be passed through; the identity takes only the runtime at creation, avoiding late events and uninitialized generation fields.
                serviceLog.info(undefined, "Windows runtime host native exit", {
                  hostPid: process.pid,
                  helperPid: child.pid,
                  runtimePid: windowsRuntime.runtimePid,
                  nativeHostPid: fields.hostPid,
                  nativeHelperPid: fields.helperPid,
                  nativeRuntimePid: fields.runtimePid,
                  reason: fields.reason,
                  stage: fields.stage,
                  win32Error: fields.win32Error,
                  running: fields.running,
                  rootExited: fields.rootExited,
                  forced: fields.forced,
                  jobEmpty: fields.jobEmpty,
                });
              }
            }
          } catch {
            // A failure of diagnostic parsing or logging must not interrupt the original stderr/tail path.
          }
        }
        const diagnostic = parseSparkProcessDiagnostic(line);
        if (diagnostic && typeof runtimePid === "number") {
          // Root cause: saving only the exit tail would miss anomalies of a surviving runtime; this side channel does not depend on the debug switch.
          // The identity binds the child at creation and must not look up the current workspace, so late events after a restart do not cross processes.
          this.reportProcessLifecycle((reporter) =>
            reporter.onException?.({
              pid: runtimePid!,
              provider: SPARK_AGENT_PROVIDER,
              ...(this.lane ? { lane: this.lane } : {}),
              workspacePath: params.workspacePath,
              runtimeGeneration,
              runtimeInstanceId,
              diagnostic: {
                ...diagnostic,
                // A redaction placeholder may be longer than the original, so the length must be capped again, to avoid the IPC schema rejecting a legitimate exception.
                name: redactAgentDiagnostic(diagnostic.name).slice(
                  0,
                  SPARK_PROCESS_DIAGNOSTIC_NAME_MAX_CHARS,
                ),
                message: redactAgentDiagnostic(diagnostic.message).slice(
                  0,
                  SPARK_PROCESS_DIAGNOSTIC_MESSAGE_MAX_CHARS,
                ),
                ...(diagnostic.stack !== undefined
                  ? {
                      stack: redactAgentDiagnostic(diagnostic.stack).slice(
                        0,
                        SPARK_PROCESS_DIAGNOSTIC_STACK_MAX_CHARS,
                      ),
                    }
                  : {}),
              },
            }),
          );
          return;
        }
        stderrTail.append(line);
        debugLog(line);
      },
      ownedProcessStartedAtMs: spawnRequestedAt,
      // On POSIX the child is started by this manager with detached=true, and the pid is also the independent PGID
      // owned by the Host; after an abnormal root exit, cleanup can still reclaim same-group descendants by group.
      ...(process.platform !== "win32" && runtimePid ? { ownedProcessGroupId: runtimePid } : {}),
    });
    const client = new ZCodeProtocolClient(transport, {
      requireStorageStartup: effectiveCommand.supportsStorageStartup,
      requestTimeoutMs: this.requestTimeoutMs,
    });
    const registerNetworkCapture = () => {
      if (runtimePid) {
        const unregister = localRuntimeNetworkCapture.register(client, runtimePid);
        child.once("close", unregister);
      }
    };
    if (!windowsRuntime) registerNetworkCapture();
    // After the Agent process restarts, the Host still needs the runtime identity to tell old and new subscriptions and running commands apart.
    // The Provider Registry is rebuilt by the new Worker from the owning Environment's Config, and is no longer re-sent by the UI.
    const runtimeGeneration = (this.runtimeGenerationByWorkspaceKey.get(workspaceKey) ?? 0) + 1;
    this.runtimeGenerationByWorkspaceKey.set(workspaceKey, runtimeGeneration);
    // Lifecycle event correlation needs only the opaque identity of this runtime, and must not reuse the protocol identity that contains workspaceKey.
    const runtimeInstanceId = `agent-${randomUUID()}`;
    const runtimeIdentity: SparkAgentRuntimeIdentity = {
      generation: runtimeGeneration,
      identity: this.lane
        ? `${workspaceKey}:${runtimeGeneration}:${runtimePid ?? "unknown"}:${this.lane}`
        : `${workspaceKey}:${runtimeGeneration}:${runtimePid ?? "unknown"}`,
      ...(typeof runtimePid === "number" ? { processId: runtimePid } : {}),
      ...(this.lane ? { lane: this.lane } : {}),
      workspaceKey,
    };
    const exitDiagnostics = Promise.withResolvers<void>();
    const managed: ManagedSparkAgentProcess = {
      child,
      runtimePid,
      client,
      exited: false,
      exitDiagnosticsCompleted: exitDiagnostics.promise,
      readyReported: false,
      runtimeIdentity,
      runtimeInstanceId,
      spawned: false,
      startedAt,
      workspace: {
        workspacePath: params.workspacePath,
        ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
      },
    };
    this.processesByWorkspaceKey.set(workspaceKey, managed);
    this.ownedProcesses.add(managed);
    const publishStorage = () => {
      if (this.processesByWorkspaceKey.get(workspaceKey) !== managed) return;
      if (client.storageStartup.isWaiting) this.clearIdleTimer(managed);
      else if (
        client.storageStartup.snapshot?.phase === "ready" &&
        client.pendingOperationRequestCount === 0
      ) {
        this.scheduleIdleReclaim(workspaceKey, managed);
      }
      for (const binding of this.bindings.values()) {
        if (binding.processKey !== workspaceKey) continue;
        this.storageStartupEmitter.fire({
          workspaceKey: resolveWorkspaceKey(binding.workspace),
          snapshot: {
            generation: runtimeGeneration,
            state: client.storageStartup.snapshot ?? null,
          },
        });
      }
    };
    client.storageStartup.onDidChange(publishStorage);
    publishStorage();
    if (this.idleTimeoutMs) {
      client.onPendingRequestsDrained(() => this.scheduleIdleReclaim(workspaceKey, managed));
    }
    const onSpawn = () => {
      if (managed.exited) return;
      managed.spawned = true;
      // Node spawn() returns the ChildProcess first and then asynchronously reports a cwd/command ENOENT.
      // The old code published runtimeRestarted before confirming spawn success, subscribers reconnected right away and triggered another
      // start, finally forming a self-exciting storm of failed start -> fake restart -> reconnect. Only the spawn event shows that
      // the new CLI runtime really exists, and only then can v4 subscribers be safely notified to resubscribe.
      if (this.processesByWorkspaceKey.get(workspaceKey) === managed) {
        for (const binding of this.bindings.values()) {
          if (binding.processKey === workspaceKey) this.publishAvailable(managed, binding);
        }
      }
      if (typeof runtimePid === "number") {
        this.reportProcessLifecycle((reporter) =>
          reporter.onSpawn({
            pid: runtimePid!,
            provider: SPARK_AGENT_PROVIDER,
            ...(this.lane ? { lane: this.lane } : {}),
            workspacePath: params.workspacePath,
            command: effectiveCommand.command,
            args: effectiveCommand.args ?? [],
            startedAt,
            runtimeGeneration,
            runtimeInstanceId,
          }),
        );
      }
      this.reportRuntimeReady(managed);
      log("Spark agent process started", {
        workspaceKey,
        command: effectiveCommand.command,
        cwd: spawnPreflight.cwd,
        pid: runtimePid,
        runtimeHostPid: windowsRuntime?.child.pid,
        durationMs: Date.now() - startStartedAt,
      });
    };
    if (!windowsRuntime) child.once("spawn", onSpawn);
    child.once("error", (error) => {
      errorLog(
        `Spark agent process error${this.processLifecycleReporter?.onError ? ` ${SPARK_AGENT_LIFECYCLE_LOG_MARKER}` : ""}`,
        {
          workspaceKey,
          pid: runtimePid,
          runtimeHostPid: windowsRuntime?.child.pid,
          runtimeIdentity: runtimeIdentity.identity,
          errorName: error.name,
          errorMessage: error.message,
          errorStack: error.stack,
          spawnPreflight,
        },
      );
      const errno = error as NodeJS.ErrnoException;
      this.reportProcessLifecycle((reporter) =>
        reporter.onError?.({
          pid: typeof runtimePid === "number" ? runtimePid : null,
          provider: SPARK_AGENT_PROVIDER,
          ...(this.lane ? { lane: this.lane } : {}),
          workspacePath: params.workspacePath,
          command: effectiveCommand.command,
          args: effectiveCommand.args ?? [],
          errorName: error.name || "Error",
          ...(typeof errno.code === "string" ? { errorCode: errno.code } : {}),
          errorMessage: error.message,
          ...(error.stack ? { errorStack: error.stack } : {}),
          runtimeGeneration,
          runtimeInstanceId,
          occurredAt: Date.now(),
        }),
      );
      if (child.pid == null) {
        exitDiagnostics.resolve();
        this.ownedProcesses.delete(managed);
      }
    });
    const onExit = async (code: number | null, signal: NodeJS.Signals | null) => {
      try {
        managed.exited = true;
        this.clearIdleTimer(managed);
        const endedAt = Date.now();
        const terminationKind = managed.terminationIntent?.kind ?? "unexpected";
        // A protocol parse/stream fault first triggers protocol-close, and then the Host reclaims the still-alive process with SIGTERM.
        // If only the active termination intent were passed through, desktop would see only the final signal and
        // could not tell a protocol fault from a controlled exit; keep the first cleanup reason as the structured root cause.
        const terminationReason = managed.terminationIntent?.reason ?? managed.firstCleanupReason;
        // The protocol is already invalid, but exit comes before stderr EOF; keep the old runtime's closure identity to collect the last diagnostics.
        await transport.waitForStderrDrain();
        const stderr = stderrTail.snapshot();
        const exitContext = {
          workspaceKey,
          pid: runtimePid,
          runtimeHostPid: windowsRuntime?.child.pid,
          runtimeIdentity: runtimeIdentity.identity,
          code,
          signal,
          terminationKind,
          terminationReason,
        };
        // Previously the log had only the new 'process started', lacking the exit trail of the old pid.
        // After an agent native crash the UI sees only protocol close/Session is not active, and cannot tell whether it was a crash or an active restart.
        log("Spark agent process exited", exitContext);
        if (terminationKind === "unexpected") {
          // The Agent's top-level exception writes only to stderr and exits with a non-zero code; stderr used to go only through dev-mode
          // debug, and production logs were left with just code=1, unable to reconstruct the exception. Judging only by non-zero code is not enough: a signal crash
          // and a long-running Agent exiting 0 on its own are equally unexpected exits.
          // There is already an independent lifecycle event; explicitly mark the wrapper log, so Electron does not count it again as a JS exception.
          errorLog(
            `Spark agent process exited unexpectedly${this.processLifecycleReporter ? ` ${SPARK_AGENT_LIFECYCLE_LOG_MARKER}` : ""}`,
            {
              ...exitContext,
              stderr,
            },
          );
        }
        if (terminationKind === "unexpected" && !this.lane) {
          this.reportRuntimeExited(managed, { code, signal, endedAt });
        }
        if (typeof runtimePid === "number") {
          this.reportProcessLifecycle((reporter) =>
            reporter.onExit({
              pid: runtimePid!,
              provider: SPARK_AGENT_PROVIDER,
              ...(this.lane ? { lane: this.lane } : {}),
              workspacePath: params.workspacePath,
              exitCode: code,
              signal,
              endedAt,
              terminationKind,
              runtimeReady: managed.readyAt != null,
              ...(terminationReason ? { terminationReason } : {}),
              runtimeGeneration,
              runtimeInstanceId,
              uptimeMs: Math.max(0, endedAt - startedAt),
              stderrLineCount: stderr.lineCount,
              ...(terminationKind === "unexpected" && stderr.tail.length > 0
                ? { stderrTail: stderr.tail }
                : {}),
            }),
          );
        }
      } finally {
        exitDiagnostics.resolve();
      }
    };
    if (windowsRuntime) windowsRuntime.onRootExit(onExit);
    else child.once("exit", onExit);
    client.onRequestTimeout((event) => {
      if (this.processesByWorkspaceKey.get(workspaceKey) !== managed) {
        return;
      }
      if (event.method === "workspace/cancelGenerateText") {
        warnLog(
          "Spark agent cancel notification timed out; keeping client (best-effort control plane)",
          {
            workspaceKey,
            method: event.method,
            requestId: event.requestId,
            timeoutMs: event.timeoutMs,
            pid: runtimePid,
          },
        );
        return;
      }
      warnLog("Spark agent request timed out; disposing stale protocol client", {
        workspaceKey,
        method: event.method,
        requestId: event.requestId,
        timeoutMs: event.timeoutMs,
        pid: runtimePid,
      });
      this.processesByWorkspaceKey.delete(workspaceKey);
      this.reportRuntimeUnavailable(managed);
      // A timeout means the protocol request/response chain can no longer be trusted. The old implementation only rejected the current request,
      // but the child had still not exited, and later calls for the same workspace kept reusing the bad client and timing out repeatedly.
      // Here the process tree is reclaimed proactively, so the next getClient starts a clean app-server again.
      void this.cleanupManagedProcessWithRetry(
        managed,
        "request-timeout",
        "request-timeout",
        "request timeout",
      ).catch(() => undefined);
    });
    client.onClose(() => {
      const wasActiveClient = this.processesByWorkspaceKey.get(workspaceKey) === managed;
      log("Spark agent protocol client closed", {
        workspaceKey,
        pid: runtimePid,
        runtimeIdentity: runtimeIdentity.identity,
        wasActiveClient,
      });
      if (wasActiveClient) {
        this.processesByWorkspaceKey.delete(workspaceKey);
      }
      this.reportRuntimeUnavailable(managed);
      if (this.ownedProcesses.has(managed)) {
        // The root child's exit does not mean same-group MCP descendants have exited. Even if the protocol close
        // comes from the root process exiting, an idempotent reclaim over the original process group must complete before Host ownership is released.
        void this.cleanupManagedProcessWithRetry(
          managed,
          "protocol-close",
          "protocol-close",
          "protocol close",
        ).catch(() => undefined);
      }
    });
    if (windowsRuntime) {
      const assertAdmission = () => {
        admissionSignal.throwIfAborted();
        if (
          this.disposed ||
          (this.restartGenerationByWorkspaceKey.get(workspaceKey) ?? 0) !== startGeneration
        ) {
          throw new Error("Spark agent process start was cancelled.");
        }
      };
      try {
        // ready is an asynchronous boundary; re-check the original admission before recovering the CLI, so an old start cannot be revived across generations.
        assertAdmission();
        runtimePid = await windowsRuntime.ready();
        managed.runtimePid = runtimePid;
        runtimeIdentity.processId = runtimePid;
        runtimeIdentity.identity = this.lane
          ? `${workspaceKey}:${runtimeGeneration}:${runtimePid}:${this.lane}`
          : `${workspaceKey}:${runtimeGeneration}:${runtimePid}`;
        assertAdmission();
        registerNetworkCapture();
        await windowsRuntime.start();
        onSpawn();
      } catch (error) {
        if (this.processesByWorkspaceKey.get(workspaceKey) === managed)
          this.processesByWorkspaceKey.delete(workspaceKey);
        await this.cleanupManagedProcessWithRetry(
          managed,
          "protocol-close",
          "protocol-close",
          "start cancellation",
        ).catch(() => undefined);
        throw error;
      }
    }
    return client;
  }

  async getRuntimeIdentity(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<SparkAgentRuntimeIdentity> {
    const workspaceKey = this.processKey(params);
    const managed = this.processesByWorkspaceKey.get(workspaceKey);
    // The runtime identity is a query interface, but the old implementation reused the start-type getClient,
    // causing passive probes such as saving a provider to implicitly spawn the Agent CLI once per workspace.
    if (!managed || managed.exited || managed.child.killed) {
      throw new Error("Spark agent runtime identity is unavailable.");
    }
    return { ...managed.runtimeIdentity, workspaceKey: resolveWorkspaceKey(params) };
  }

  async canStart(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<{ available: boolean; workspaceKey: string; reason?: string }> {
    const workspaceKey = resolveWorkspaceKey(params);
    try {
      const command = await this.commandResolver({
        ...params,
        ...(this.presentationSurface ? { presentationSurface: this.presentationSurface } : {}),
        workspaceKey,
      });
      return command
        ? { available: true, workspaceKey }
        : {
            available: false,
            workspaceKey,
            reason: "SPARK_AGENT_SERVER_COMMAND is not configured",
          };
    } catch (error) {
      return {
        available: false,
        workspaceKey,
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async disposeWorkspace(params: {
    workspacePath: string;
    workspaceIdentity?: string;
  }): Promise<void> {
    this.bindingFlights.delete(resolveWorkspaceKey(params));
    const workspaceKey = this.processKey(params);
    const closing = this.closing.get(workspaceKey);
    if (closing) {
      await closing;
      return;
    }
    this.restartGenerationByWorkspaceKey.set(
      workspaceKey,
      (this.restartGenerationByWorkspaceKey.get(workspaceKey) ?? 0) + 1,
    );
    this.abortPendingStarts(workspaceKey);
    const managed =
      this.processesByWorkspaceKey.get(workspaceKey) ??
      [...this.ownedProcesses].find(
        (candidate) => candidate.runtimeIdentity.workspaceKey === workspaceKey,
      );
    this.processesByWorkspaceKey.delete(workspaceKey);
    // dispose must not delete a not-yet-finished start promise from the tracking table. Deleting it would let
    // the next getClient from recovery/UI spawn again, and the old promise might then write back into the process pool past the asynchronous
    // resolve, forming a spawn/dispose storm for the same workspace. The generation check makes the old
    // promise fail before it really spawns, and finally then cleans the map by promise identity.
    if (managed) {
      // restartWorkspaceProcess reclaims the physical process bound to that workspace, including all shared workspaces.
      // disposeAll cannot be reused, otherwise it would mark the whole manager as closed, and later first-send/warmup could not start it again.
      this.reportRuntimeUnavailable(managed);
      await this.cleanupManagedProcessWithRetry(
        managed,
        "workspace-dispose",
        "workspace-dispose-retry",
        "workspace dispose",
      );
    }
  }

  private abortPendingStarts(
    workspaceKey: string,
    reason = new Error("Spark agent process start was cancelled."),
  ): void {
    const controllers = this.startAdmissionAbortControllersByWorkspaceKey.get(workspaceKey);
    if (!controllers) {
      return;
    }
    for (const controller of controllers) {
      controller.abort(reason);
    }
  }

  private abortAllPendingStarts(
    reason = new Error("Spark agent process manager is disposed."),
  ): void {
    for (const workspaceKey of this.startAdmissionAbortControllersByWorkspaceKey.keys()) {
      this.abortPendingStarts(workspaceKey, reason);
    }
  }

  disposeAll(): void {
    this.disposed = true;
    this.storageStartupEmitter.dispose();
    this.abortAllPendingStarts();
    for (const managed of this.ownedProcesses) {
      this.recordTerminationIntent(managed, "manager-dispose");
      this.reportRuntimeUnavailable(managed);
      managed.client.dispose();
    }
    this.processesByWorkspaceKey.clear();
    this.startingByWorkspaceKey.clear();
  }

  async disposeAllAndWait(): Promise<void> {
    if (this.disposeAllInFlight) {
      return this.disposeAllInFlight;
    }
    this.disposed = true;
    this.storageStartupEmitter.dispose();
    this.abortAllPendingStarts();

    const managedProcesses = [...this.ownedProcesses];
    for (const managed of managedProcesses) {
      this.reportRuntimeUnavailable(managed);
    }
    this.processesByWorkspaceKey.clear();
    this.startingByWorkspaceKey.clear();

    // When the app/host exits, the old logic only disposed the client synchronously, and the SIGKILL fallback of the underlying process tree
    // depends on an unref timer; after the host itself exits the timer never runs, and zcode-cli would be left as an orphan process.
    // Here the host can wait for each workspace's agent process tree to finish graceful + force cleanup.
    this.disposeAllInFlight = Promise.all(
      managedProcesses.map((managed) => this.cleanupManagedProcessForShutdown(managed)),
    ).then(() => undefined);
    try {
      await this.disposeAllInFlight;
    } finally {
      this.disposeAllInFlight = undefined;
    }
  }
}
