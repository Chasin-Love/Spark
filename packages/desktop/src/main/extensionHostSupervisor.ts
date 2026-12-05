// The Main-side extension process supervisor (docs/plugins/extension-host.md sections 3.2, 12.1).
// Process management, log forwarding and exit closeout are copied from desktopCronScheduler.ts; crash recovery is new:
// gen generations, crash budget, liveness probes, an env-var whitelist, scheduled restart and reload, and matchmaking a Window Host.
// Log console (section 16.8): the supervisor is the sole owner of the log ring buffer; the same line written to the log file also enters the buffer.
import { MessageChannelMain, utilityProcess as electronUtilityProcess } from "electron";
import type { UtilityProcess as ElectronUtilityProcess } from "electron";
import {
  EXTENSION_LOG_BUFFER_LIMIT,
  extensionHostToMainMessageSchema,
  extensionWindowToMainMessageSchema,
  truncateExtensionLogMessage,
  type ExtensionHostStatus,
  type ExtensionLogEntry,
  type ExtensionLogLevel,
  type MainToExtensionHostMessage,
  type MainToExtensionWindowMessage,
} from "@spark/shared/extension-host";
import type {
  ExtensionHostNetworkSettings,
  ExtensionHostSupervisor,
  ExtensionHostSupervisorDeps,
} from "#src/extension-host/contract.js";
import { extensionHostModulePath } from "#src/main/desktopRuntimeEnv.js";

/**
 * At most 3 automatic restarts within 5 minutes, backing off 1s, 2s, 4s; stop on the 4th crash.
 * Fix: the first implementation stopped at "3 crashes", so the 4s backoff could never be used, contradicting the backoff table.
 * The cap is derived from the backoff table's length, keeping a single source for both.
 */
const CRASH_WINDOW_MS = 5 * 60_000;
const RESTART_BACKOFF_MS = [1_000, 2_000, 4_000] as const;
const MAX_AUTO_RESTARTS = RESTART_BACKOFF_MS.length;
/** Probe every 5 seconds; 3 consecutive no-responses judge it hung. All builds behave the same. */
const PROBE_INTERVAL_MS = 5_000;
const PROBE_MAX_MISSES = 3;
const DISPOSE_FORCE_KILL_MS = 1_500;

/**
 * Env-var whitelist: the extension process runs third-party code and does not inherit the Window Host's environment
 * (which holds telemetry credentials and OAuth config, desktopRuntimeEnv.ts). The whitelist is defined only here.
 */
export const EXTENSION_HOST_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SystemRoot",
  "windir",
  "APPDATA",
  "LOCALAPPDATA",
  "NODE_ENV",
] as const;

const PROXY_ENV_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] as const;
const NO_PROXY_ENV_KEYS = ["NO_PROXY", "no_proxy"] as const;
const CA_ENV_KEYS = ["NODE_EXTRA_CA_CERTS"] as const;

/** Proxy address translation, same as the CLI (agentProxyEnv.ts, the CLI's subprocess-env.ts): a bare host:port gets http:// prepended. */
function normalizeProxy(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
}

/** Normalize No Proxy to comma-separated with empty items dropped, same as the CLI. */
function normalizeNoProxy(value: string | undefined): string | undefined {
  const tokens = value
    ?.split(",")
    .map((token) => token.trim())
    .filter(Boolean);
  return tokens && tokens.length > 0 ? tokens.join(",") : undefined;
}

/**
 * Write the settings page value in both case forms: Node's env proxy prefers lowercase (http_proxy before HTTP_PROXY).
 * Windows variable names are case-insensitive, so only one is written.
 */
function setEnv(
  env: Record<string, string>,
  keys: readonly string[],
  value: string,
  platform: NodeJS.Platform,
): void {
  const seen = new Set<string>();
  for (const key of keys) {
    const identity = platform === "win32" ? key.toUpperCase() : key;
    if (seen.has(identity)) continue;
    seen.add(identity);
    env[key] = value;
  }
}

/**
 * Whitelist plus the settings page's network egress (sections 12.1, 18.1 H3). Proxy, No Proxy and custom CA come only from the settings page,
 * same as the CLI: a blank settings page means direct connection, never reading same-named variables from the shell environment.
 * Fix cause (user decision, 2026-11-05): initially a blank settings page fell back to Main's env proxy variables while the CLI connected directly,
 * leaving the two processes' egress rules inconsistent and the settings page's "does not read system environment variables" note untrue for extensions. So these variables stay off the whitelist.
 */
export function buildExtensionHostEnv(
  source: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  network: ExtensionHostNetworkSettings = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  const seen = new Set<string>();
  for (const key of EXTENSION_HOST_ENV_ALLOWLIST) {
    // Windows env var names are case-insensitive: HTTP_PROXY and http_proxy are the same variable, passed only once.
    const identity = platform === "win32" ? key.toUpperCase() : key;
    if (seen.has(identity)) continue;
    const value = source[key];
    if (value === undefined) continue;
    seen.add(identity);
    env[key] = value;
  }
  const proxy = normalizeProxy(network.httpProxy);
  if (proxy) setEnv(env, PROXY_ENV_KEYS, proxy, platform);
  const noProxy = normalizeNoProxy(network.noProxy);
  if (noProxy) setEnv(env, NO_PROXY_ENV_KEYS, noProxy, platform);
  const caCertPath = network.caCertPath?.trim();
  if (caCertPath) setEnv(env, CA_ENV_KEYS, caCertPath, platform);
  env.SPARK_PROCESS_LABEL = "extension-host";
  return env;
}

/** The log records only whether each item is configured on the settings page, never addresses or paths: a proxy address may carry account credentials. */
function describeNetworkSources(network: ExtensionHostNetworkSettings): string {
  const source = (configured: string | undefined) => (configured?.trim() ? "settings" : "none");
  return `proxy=${source(network.httpProxy)} noProxy=${source(network.noProxy)} ca=${source(network.caCertPath)}`;
}

interface WindowHostEntry {
  ready: boolean;
}

type ExitIntent = "planned" | "dispose" | "unresponsive";

export function createExtensionHostSupervisor(
  deps: ExtensionHostSupervisorDeps,
): ExtensionHostSupervisor {
  const { logger } = deps;
  const windowHosts = new Map<ElectronUtilityProcess, WindowHostEntry>();
  let paired: ElectronUtilityProcess | null = null;
  let child: ElectronUtilityProcess | null = null;
  let childReady = false;
  let gen = 0;
  let status: ExtensionHostStatus = { state: "starting", gen: 0 };
  let crashTimes: number[] = [];
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let probeTimer: ReturnType<typeof setInterval> | null = null;
  let probeSeq = 0;
  let awaitingProbe = false;
  let probeMisses = 0;
  let exitIntent: ExitIntent | null = null;
  let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
  let disposing = false;
  let disposePromise: Promise<void> | null = null;
  /** Log ring buffer: the latest EXTENSION_LOG_BUFFER_LIMIT entries, seq increasing consecutively. Kept as usual across extension process crashes and restarts. */
  const logEntries: ExtensionLogEntry[] = [];
  let logSeq = 0;
  /** Entries appended this event-loop turn, not yet pushed to a Window Host. */
  let pendingLogs: ExtensionLogEntry[] = [];
  let logFlushScheduled = false;

  const prefix = (target = gen) => `[extension-host] gen=${target}`;

  const postToWindowHost = (
    host: ElectronUtilityProcess,
    message: MainToExtensionWindowMessage,
    transfer?: Electron.MessagePortMain[],
  ) => {
    try {
      host.postMessage(message, transfer);
    } catch (error) {
      logger.warn(`${prefix()} post to window host failed:`, error);
    }
  };

  /** Entries appended in the same event-loop turn merge into one batch, pushed to every ready Window Host (same as status pushes). No timers. */
  const flushLogs = () => {
    logFlushScheduled = false;
    const entries = pendingLogs;
    pendingLogs = [];
    for (const [host, entry] of windowHosts) {
      if (entry.ready) postToWindowHost(host, { type: "extension-host/logs", entries });
    }
  };

  /**
   * Write the log file (format unchanged: `[extension-host] gen=N [pluginId] message`); the same line enters the ring buffer.
   * The buffered message carries no prefix and truncates past 4KB; the log file writes the full content.
   * Note: a postToWindowHost send failure writes only the log file and never goes through here, or a persistent send failure would loop the push.
   */
  const log = (
    level: ExtensionLogLevel,
    message: string,
    options: { gen?: number; pluginId?: string } = {},
  ) => {
    const target = options.gen ?? gen;
    logger[level](
      `${prefix(target)}${options.pluginId ? ` [${options.pluginId}]` : ""} ${message}`,
    );
    logSeq += 1;
    const entry: ExtensionLogEntry = {
      seq: logSeq,
      ts: Date.now(),
      level,
      gen: target,
      ...(options.pluginId ? { pluginId: options.pluginId } : {}),
      message: truncateExtensionLogMessage(message),
    };
    logEntries.push(entry);
    if (logEntries.length > EXTENSION_LOG_BUFFER_LIMIT) logEntries.shift();
    pendingLogs.push(entry);
    if (!logFlushScheduled) {
      logFlushScheduled = true;
      setImmediate(flushLogs);
    }
  };

  const postToChild = (
    message: MainToExtensionHostMessage,
    transfer?: Electron.MessagePortMain[],
  ) => {
    try {
      child?.postMessage(message, transfer);
    } catch (error) {
      logger.warn(`${prefix()} post to extension host failed:`, error);
    }
  };

  const setStatus = (next: ExtensionHostStatus) => {
    status = next;
    log("info", `status=${next.state}${next.reason ? ` reason=${next.reason}` : ""}`, {
      gen: next.gen,
    });
    for (const [host, entry] of windowHosts) {
      if (entry.ready) postToWindowHost(host, { type: "extension-host/status", status });
    }
  };

  /** Matchmake only one Window Host at a time; when there is none, give it to the next Window Host that becomes ready. */
  const pair = () => {
    if (!child || !childReady || disposing) return;
    const target =
      paired && windowHosts.get(paired)?.ready
        ? paired
        : ([...windowHosts].find(([, entry]) => entry.ready)?.[0] ?? null);
    if (!target) return;
    const { port1, port2 } = new MessageChannelMain();
    postToWindowHost(target, { type: "extension-host/pair", gen }, [port1]);
    postToChild({ type: "extension-host/attach-window", gen }, [port2]);
    paired = target;
    log("info", `paired window host pid=${target.pid ?? "unknown"}`);
  };

  const stopProbe = () => {
    if (probeTimer) clearInterval(probeTimer);
    probeTimer = null;
    awaitingProbe = false;
    probeMisses = 0;
  };

  const startProbe = (target: ElectronUtilityProcess) => {
    stopProbe();
    probeTimer = setInterval(() => {
      if (child !== target) return;
      if (awaitingProbe) {
        probeMisses += 1;
        if (probeMisses >= PROBE_MAX_MISSES) {
          // The probe is answered by the extension process's event loop; consecutive no-responses mean some extension has wedged the event loop.
          log(
            "error",
            `unresponsive: ${probeMisses} probes missed in ${(probeMisses * PROBE_INTERVAL_MS) / 1000}s, killing pid=${target.pid ?? "unknown"}`,
          );
          stopProbe();
          exitIntent = "unresponsive";
          target.kill();
          return;
        }
      }
      probeSeq += 1;
      awaitingProbe = true;
      postToChild({ type: "extension-host/probe", seq: probeSeq });
    }, PROBE_INTERVAL_MS);
  };

  const relayStream = (
    stream: NodeJS.ReadableStream | null | undefined,
    level: "info" | "warn",
  ) => {
    stream?.on("data", (data: Buffer) => {
      for (const line of data.toString().split(/\r?\n/)) {
        if (line.trim()) log(level, `[${level === "info" ? "stdout" : "stderr"}] ${line}`);
      }
    });
  };

  /** The settings page's network egress (section 18.1 H3): read once before every start, so "reload extensions" after a settings change takes effect. On read failure, only the Main environment is used. */
  const readNetworkSettings = async (): Promise<ExtensionHostNetworkSettings> => {
    if (!deps.readNetworkSettings) return {};
    try {
      return await deps.readNetworkSettings();
    } catch (error) {
      log(
        "warn",
        `network settings unavailable; using the main process environment (${error instanceof Error ? error.name : "unknown"})`,
      );
      return {};
    }
  };

  const spawn = () => {
    if (disposing) return;
    restartTimer = null;
    gen += 1;
    const myGen = gen;
    childReady = false;
    setStatus({ state: "starting", gen: myGen });
    void readNetworkSettings().then((network) => {
      // A restart during the settings read (gen changed) or exit started: this generation is void, no fork.
      if (disposing || gen !== myGen) return;
      fork(myGen, network);
    });
  };

  const fork = (myGen: number, network: ExtensionHostNetworkSettings) => {
    const env = buildExtensionHostEnv(process.env, process.platform, network);
    log("info", `network ${describeNetworkSources(network)}`, { gen: myGen });
    const next = electronUtilityProcess.fork(extensionHostModulePath, [], {
      serviceName: "spark-extension-host",
      execArgv: ["--no-warnings"],
      env,
      stdio: "pipe",
    });
    child = next;
    // pid is available only after the spawn event.
    next.once("spawn", () => {
      log("info", `forked extension host pid=${next.pid ?? "unknown"}`, { gen: myGen });
    });
    relayStream(next.stdout, "info");
    relayStream(next.stderr, "warn");
    next.on("message", (raw: unknown) => {
      if (child !== next) return;
      const parsed = extensionHostToMainMessageSchema.safeParse(raw);
      if (!parsed.success) return;
      const message = parsed.data;
      if (message.type === "extension-host/probe-ack") {
        awaitingProbe = false;
        probeMisses = 0;
        return;
      }
      if (message.type === "extension-host/log") {
        log(message.level, message.message, {
          gen: myGen,
          ...(message.pluginId ? { pluginId: message.pluginId } : {}),
        });
        return;
      }
      if (message.type === "extension-host/ready") {
        childReady = true;
        setStatus({ state: "running", gen: myGen });
        pair();
        return;
      }
      if (message.type === "extension-host/request-restart") {
        log("info", `planned restart requested: ${message.reason}`, { gen: myGen });
        restart("planned");
      }
    });
    next.once("exit", (code) => onExit(next, myGen, code));
    postToChild({ type: "extension-host/init", gen: myGen });
    startProbe(next);
  };

  const onExit = (exited: ElectronUtilityProcess, exitedGen: number, code: number) => {
    if (forceKillTimer) clearTimeout(forceKillTimer);
    forceKillTimer = null;
    if (child !== exited) return;
    stopProbe();
    child = null;
    childReady = false;
    const intent = exitIntent;
    exitIntent = null;
    log("info", `extension host exited code=${code} intent=${intent ?? "crash"}`, {
      gen: exitedGen,
    });
    if (disposing || intent === "dispose") return;
    if (intent === "planned") {
      // Scheduled restarts and reloads do not count against the crash budget.
      spawn();
      return;
    }
    const now = Date.now();
    crashTimes = [...crashTimes.filter((time) => now - time < CRASH_WINDOW_MS), now];
    const reason = intent === "unresponsive" ? "unresponsive" : `crashed (code=${code})`;
    if (crashTimes.length > MAX_AUTO_RESTARTS) {
      log(
        "error",
        `crash budget exhausted (${crashTimes.length} in ${CRASH_WINDOW_MS / 60_000} min); not restarting`,
        { gen: exitedGen },
      );
      setStatus({ state: "stopped", gen: exitedGen, reason });
      return;
    }
    const delay = RESTART_BACKOFF_MS[crashTimes.length - 1]!;
    setStatus({ state: "restarting", gen: exitedGen, reason });
    log("warn", `restarting in ${delay}ms (restart ${crashTimes.length}/${MAX_AUTO_RESTARTS})`, {
      gen: exitedGen,
    });
    restartTimer = setTimeout(spawn, delay);
  };

  /** Let the current process exit gracefully (deactivate shares 1 second), force-kill after 1.5 seconds. After exit, intent decides whether to restart. */
  const stopChild = (intent: ExitIntent) => {
    const target = child;
    if (!target) return;
    stopProbe();
    exitIntent = intent;
    postToChild({ type: "extension-host/dispose" });
    if (forceKillTimer) clearTimeout(forceKillTimer);
    forceKillTimer = setTimeout(() => {
      if (child === target) {
        log("warn", `dispose timed out; force killing pid=${target.pid ?? "unknown"}`);
        target.kill();
      }
    }, DISPOSE_FORCE_KILL_MS);
  };

  const restart = (intent: "planned") => {
    if (disposing) return;
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = null;
    if (child) stopChild(intent);
    else spawn();
  };

  return {
    trackWindowHost(host) {
      if (windowHosts.has(host)) return;
      const entry: WindowHostEntry = { ready: false };
      windowHosts.set(host, entry);
      host.on("message", (raw: unknown) => {
        const parsed = extensionWindowToMainMessageSchema.safeParse(raw);
        if (!parsed.success) return;
        if (parsed.data.type === "extension-host/window-ready") {
          entry.ready = true;
          postToWindowHost(host, { type: "extension-host/status", status });
          // The extension process is needed only when a Window Host can give it the plugin manifest: spawn when the first Window Host becomes ready.
          if (gen === 0) spawn();
          else if (!paired || paired === host) pair();
          return;
        }
        if (parsed.data.type === "extension-host/reload") {
          log("info", "reload requested; crash budget reset");
          crashTimes = [];
          restart("planned");
          return;
        }
        if (parsed.data.type === "extension-host/logs-request") {
          // Replay the buffer on the spot (section 16.8): seq is consecutive within the buffer, so the part after sinceSeq is a direct slice.
          // The not-yet-pushed pendingLogs are already in the buffer too; the batch arriving later is deduped by the Renderer per seq.
          const { requestId, sinceSeq } = parsed.data;
          const firstSeq = logEntries[0]?.seq ?? logSeq + 1;
          const entries =
            sinceSeq === undefined
              ? [...logEntries]
              : logEntries.slice(Math.max(0, sinceSeq - firstSeq + 1));
          postToWindowHost(host, {
            type: "extension-host/logs-snapshot",
            requestId,
            entries,
            lastSeq: logSeq,
          });
        }
      });
      host.once("exit", () => {
        windowHosts.delete(host);
        if (paired !== host) return;
        paired = null;
        pair();
      });
    },
    dispose() {
      if (disposePromise) return disposePromise;
      disposing = true;
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = null;
      const target = child;
      if (!target) {
        disposePromise = Promise.resolve();
        return disposePromise;
      }
      disposePromise = new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            target.kill();
          } catch {
            // Ignore.
          }
          resolve();
        }, DISPOSE_FORCE_KILL_MS);
        target.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        stopProbe();
        exitIntent = "dispose";
        postToChild({ type: "extension-host/dispose" });
      });
      return disposePromise;
    },
  };
}
