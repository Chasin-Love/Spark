import { AsyncLocalStorage } from "node:async_hooks";
import { setGlobalProxyFromEnv } from "node:http";
import { sep } from "node:path";
import { format } from "node:util";
import { ExtensionError, type ExtensionHostToMainMessage } from "@spark/shared/extension-host";

// Runtime guardrails of the extension process (docs/plugins/extension-host.md section 7.1):
// - Uncaught errors in extension code are only logged, attributed to their plugin, and never take the process down.
// - An extension calling process.exit throws; the host exits itself via exitHost.
// - Logs go to Main over parentPort, and Main writes them to disk with an [extension-host] prefix.

interface Attribution {
  pluginId: string;
}

const attribution = new AsyncLocalStorage<Attribution>();
/** Plugin root directory to plugin id. When AsyncLocalStorage has no context (such as some uncaught errors), attribute by stack path. */
const pluginRoots = new Map<string, string>();
const realExit = process.exit.bind(process) as (code?: number) => never;

export function postToMain(message: ExtensionHostToMainMessage): void {
  try {
    process.parentPort?.postMessage(message);
  } catch {
    // When parentPort is closed (Main is exiting) there is nowhere to write; drop it.
  }
}

export function hostLog(
  level: "info" | "warn" | "error",
  message: string,
  pluginId?: string,
): void {
  postToMain({ type: "extension-host/log", level, message, ...(pluginId ? { pluginId } : {}) });
}

/**
 * Open the environment proxy (docs/plugins/extension-host.md sections 12.1 and 18.1 H3): the supervisor has already translated the settings page proxy and No Proxy
 * into this process's environment variables. Node does not read these variables by default; global fetch and http(s).request must opt in via
 * http.setGlobalProxyFromEnv() (provided by Node 24.21 in Electron 44). This is global state, called once by the host before loading any extension.
 * A custom CA does not need this: NODE_EXTRA_CA_CERTS is read by Node at process start.
 * When the proxy address is invalid, only log the error code (the address may carry credentials); extensions load as usual and requests go direct.
 */
export function enableEnvironmentProxy(): void {
  const env = process.env;
  const configured = Boolean(
    env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY,
  );
  if (!configured) {
    hostLog("info", "environment proxy: not configured");
    return;
  }
  try {
    setGlobalProxyFromEnv(env);
    hostLog(
      "info",
      `environment proxy: enabled noProxy=${env.no_proxy || env.NO_PROXY ? "set" : "unset"}`,
    );
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    hostLog(
      "warn",
      `environment proxy: not enabled (${typeof code === "string" ? code : "error"})`,
    );
  }
}

export function formatLogArgs(args: readonly unknown[]): string {
  return format(...args);
}

/** Run extension code (activation, commands, listeners, deactivate) inside the plugin attribution context. */
export function runAsPlugin<T>(pluginId: string, fn: () => T): T {
  return attribution.run({ pluginId }, fn);
}

export function registerPluginRoot(rootPath: string, pluginId: string): void {
  pluginRoots.set(rootPath.endsWith(sep) ? rootPath : `${rootPath}${sep}`, pluginId);
}

export function unregisterPluginRoot(rootPath: string): void {
  pluginRoots.delete(rootPath.endsWith(sep) ? rootPath : `${rootPath}${sep}`);
}

function attributeError(error: unknown): string | undefined {
  const current = attribution.getStore()?.pluginId;
  if (current) return current;
  const stack = error instanceof Error ? (error.stack ?? "") : "";
  for (const [root, pluginId] of pluginRoots) {
    if (stack.includes(root)) return pluginId;
  }
  return undefined;
}

function describeError(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

export function exitHost(code: number): never {
  return realExit(code);
}

/** Called once first at the process entry. */
export function installRuntimeGuards(): void {
  process.exit = ((code?: number) => {
    throw new ExtensionError(
      "internal",
      `process.exit(${code ?? ""}) is not allowed in extensions`,
    );
  }) as typeof process.exit;
  attributeConsole();
  process.on("uncaughtException", (error) => {
    const pluginId = attributeError(error);
    hostLog("error", `uncaught exception: ${describeError(error)}`, pluginId);
  });
  process.on("unhandledRejection", (reason) => {
    const pluginId = attributeError(reason);
    hostLog("error", `unhandled rejection: ${describeError(reason)}`, pluginId);
  });
}

/**
 * Attribute console.* in extension code per plugin (docs/plugins/extension-host.md section 16.8).
 * Why: previously only ctx.log carried the plugin id; console.* wrote straight to stdout, appearing in the log console as unattributed
 * [stdout] lines, invisible when filtering by plugin; yet console.log is what plugin authors use most.
 * Fix: reuse the existing AsyncLocalStorage attribution context (activation, commands, listeners, views all run inside runAsPlugin).
 * Calls inside a plugin context become logs with the plugin id; calls outside (the host itself, dependency libraries) keep writing stdout as-is.
 */
function attributeConsole(): void {
  const levels = {
    debug: "info",
    log: "info",
    info: "info",
    warn: "warn",
    error: "error",
  } as const;
  for (const [method, level] of Object.entries(levels) as Array<
    [keyof typeof levels, "info" | "warn" | "error"]
  >) {
    const original = console[method].bind(console);
    console[method] = (...args: unknown[]) => {
      const pluginId = attribution.getStore()?.pluginId;
      if (pluginId) hostLog(level, formatLogArgs(args), pluginId);
      else original(...args);
    };
  }
}
