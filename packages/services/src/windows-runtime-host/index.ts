import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type {
  WindowsRuntimeHost,
  WindowsRuntimeHostSpawnOptions,
} from "#src/windows-runtime-host/contract.js";

export type { WindowsRuntimeHost } from "#src/windows-runtime-host/contract.js";

const log = createServiceLogger("windows-runtime-host");
function writeLog(level: "info" | "warn" | "error", message: string, fields: unknown): void {
  try {
    log[level](undefined, message, fields);
  } catch {
    // A diagnostic sink failure must not interrupt the original callback, process registration or Job cleanup.
  }
}

async function resolveHelper(): Promise<string> {
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const candidates = process.env.SPARK_RUNTIME_HOST_PATH
    ? [process.env.SPARK_RUNTIME_HOST_PATH]
    : [
        ...(resources ? [join(resources, "tools/runtime-host/forge-runtime-host.exe")] : []),
        ...(process.env.SPARK_SERVER_RUNTIME_ROOT
          ? [
              join(
                process.env.SPARK_SERVER_RUNTIME_ROOT,
                "tools/runtime-host/forge-runtime-host.exe",
              ),
            ]
          : []),
        join(
          process.cwd(),
          "bundled-tools",
          `win32-${process.arch}`,
          "runtime-host/forge-runtime-host.exe",
        ),
        join(
          process.cwd(),
          "packages/desktop/bundled-tools",
          `win32-${process.arch}`,
          "runtime-host/forge-runtime-host.exe",
        ),
        join(
          process.cwd(),
          "../desktop/bundled-tools",
          `win32-${process.arch}`,
          "runtime-host/forge-runtime-host.exe",
        ),
      ];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      /* Continue looking for an explicit deployment location. */
    }
  }
  throw new Error(
    "Windows runtime host is missing. Prepare the runtime assets before starting CLI.",
  );
}

function until<T>(promise: Promise<T>, deadlineAtMs: number, stage: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Windows runtime ${stage} timed out`)),
      Math.max(0, deadlineAtMs - Date.now()),
    );
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

export async function spawnWindowsRuntimeHost(
  options: WindowsRuntimeHostSpawnOptions,
): Promise<WindowsRuntimeHost> {
  const helper = await resolveHelper();
  options.signal.throwIfAborted();
  const jobName = `Local\\forge-runtime-${randomUUID()}`;
  const pipeName = `\\\\.\\pipe\\forge-runtime-${randomUUID()}`;
  const runId = randomUUID();
  let helperPid: number | undefined;
  const ready = Promise.withResolvers<number>();
  const started = Promise.withResolvers<void>();
  const empty = Promise.withResolvers<void>();
  const exited = Promise.withResolvers<void>();
  // These facts may precede the caller's wait; always keep a rejection listener, so that a startup cancellation does not produce an unhandled rejection.
  for (const promise of [ready.promise, started.promise, empty.promise])
    void promise.catch(() => undefined);
  let runtimePid: number | undefined;
  let socket: Socket | undefined;
  let isEmpty = false;
  let rootExit: number | null | undefined;
  let startedConfirmed = false;
  let closeSent = false;
  let startSent = false;
  // Pipe EOF and helper exit are not ordered; keep only legal frames and the local destroy intent, and do not infer who terminated from log order.
  let rootSeen = false;
  let lastFrame: "none" | "ready" | "started" | "root" | "empty" = "none";
  let destroyReason = "none";
  const identity = () => ({ runId, hostPid: process.pid, helperPid, runtimePid });
  const controlState = () => ({
    ...identity(),
    rootSeen,
    empty: isEmpty,
    lastFrame,
    closeSent,
    destroyReason,
  });
  const listeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
  const publishExit = (code: number | null) => {
    if (rootExit !== undefined) return;
    rootExit = code;
    for (const listener of listeners) listener(code, null);
  };
  const fail = (error: Error) => {
    ready.reject(error);
    started.reject(error);
    if (!isEmpty) empty.reject(error);
  };
  const server = createServer((connection) => {
    if (socket) {
      connection.destroy();
      return;
    }
    socket = connection;
    server.close();
    connection.setEncoding("utf8");
    let pending = "";
    connection.on("data", (chunk: string) => {
      pending += chunk;
      if (pending.length > 4096) {
        fail(new Error("Invalid runtime control frame"));
        destroyReason = "invalid_frame";
        connection.destroy();
        return;
      }
      let newline: number;
      while ((newline = pending.indexOf("\n")) !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        const readyMatch = /^ready ([1-9][0-9]*)$/.exec(line);
        const rootMatch = /^root ([0-9]+)$/.exec(line);
        if (readyMatch && !startSent && !closeSent) {
          lastFrame = "ready";
          runtimePid = Number(readyMatch[1]);
          ready.resolve(runtimePid);
        } else if (line === "started" && startSent && !startedConfirmed) {
          lastFrame = "started";
          startedConfirmed = true;
          started.resolve();
        } else if (rootMatch && rootExit === undefined) {
          lastFrame = "root";
          rootSeen = true;
          publishExit(Number(rootMatch[1]));
        } else if (line === "empty" && rootExit !== undefined) {
          lastFrame = "empty";
          isEmpty = true;
          empty.resolve();
        } else {
          fail(new Error(`Invalid runtime control event: ${line}`));
          destroyReason = "invalid_event";
          connection.destroy();
        }
      }
    });
    connection.on("error", (error: NodeJS.ErrnoException) => {
      writeLog("warn", "Windows runtime host control error", {
        ...identity(),
        errorCode: error.code,
        errorName: error.name,
      });
    });
    connection.once("close", (hadError) => {
      writeLog("info", "Windows runtime host control close", { ...controlState(), hadError });
      if (!isEmpty)
        fail(new Error("Windows runtime control closed before Job was confirmed empty"));
      publishExit(null);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(pipeName, resolve);
  });
  server.on("error", fail);
  if (options.signal.aborted) {
    server.close();
    options.signal.throwIfAborted();
  }
  const child = spawn(
    helper,
    [pipeName, String(process.pid), jobName, options.command, ...options.args],
    {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  helperPid = child.pid;
  writeLog("info", "Windows runtime host spawned", identity());
  const abort = () => {
    fail(new Error("Windows runtime start was cancelled"));
    if (socket && !socket.destroyed) destroyReason = "start_cancelled";
    socket?.destroy();
    server.close();
    // The creation attributes set up the CLI and the Job together; when the helper is terminated, no ungrouped suspended CLI is left.
    child.kill();
  };
  options.signal.addEventListener("abort", abort, { once: true });
  child.once("error", (error) => {
    writeLog("error", "Windows runtime host helper error", {
      ...identity(),
      errorCode: (error as NodeJS.ErrnoException).code,
      errorName: error.name,
    });
    fail(error);
    server.close();
    if (socket && !socket.destroyed) destroyReason = "helper_error";
    socket?.destroy();
  });
  child.once("exit", (code, signal) => {
    writeLog("info", "Windows runtime host helper exit", { ...controlState(), code, signal });
    exited.resolve();
    server.close();
    // exit and the last data of the control pipe belong to different event queues; judge a missing empty only after control EOF.
    if (!socket) fail(new Error("Windows runtime host exited before control handshake"));
  });
  child.once("close", () => {
    exited.resolve();
    if (child.pid === undefined) {
      isEmpty = true;
      empty.resolve();
    }
    if (!socket) publishExit(null);
    options.signal.removeEventListener("abort", abort);
  });
  if (options.signal.aborted) abort();
  const startupDeadline = Date.now() + 10_000;
  return {
    child,
    get runtimePid() {
      return runtimePid;
    },
    ready() {
      return until(ready.promise, startupDeadline, "startup");
    },
    onRootExit(listener) {
      listeners.push(listener);
      if (rootExit !== undefined) listener(rootExit, null);
    },
    async start() {
      await until(ready.promise, startupDeadline, "startup");
      options.signal.throwIfAborted();
      if (closeSent || isEmpty) throw new Error("Windows runtime is closing");
      if (!startSent) {
        startSent = true;
        socket!.write("start\n");
      }
      await until(started.promise, Date.now() + 10_000, "resume");
      options.signal.removeEventListener("abort", abort);
    },
    async close(deadlineAtMs) {
      // The native owner records only the first close; a retry after timeout only observes, and does not reallocate normal wrap-up time.
      if (!closeSent && !isEmpty && rootExit === undefined) {
        closeSent = true;
        child.stdin.once("error", () => undefined);
        child.stdin.end();
        if (socket) socket.write("close\n");
        else abort();
      }
      if (!isEmpty) {
        try {
          await until(empty.promise, deadlineAtMs, "Job cleanup");
        } catch (error) {
          // A helper abnormal exit may not have delivered empty; an old failure must not be cached permanently, and nothing may be guessed from the root PID.
          // First confirm the old helper has exited, then do a read-only check by the unique kernel Job name; on failure keep the ownership for the next active request.
          await until(exited.promise, deadlineAtMs, "host exit");
          const remaining = deadlineAtMs - Date.now();
          if (remaining <= 0) throw error;
          await new Promise<void>((resolveProbe, rejectProbe) => {
            execFile(
              helper,
              ["--check-empty", jobName],
              { timeout: remaining, windowsHide: true },
              (probeError) => (probeError ? rejectProbe(probeError) : resolveProbe()),
            );
          });
          isEmpty = true;
        }
      }
      await until(exited.promise, deadlineAtMs, "host exit");
      if (socket && !socket.destroyed) destroyReason = "cleanup_complete";
      socket?.destroy();
    },
  };
}
