import type { WindowsRuntimeHost } from "#src/windows-runtime-host/contract.js";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { Emitter } from "@spark/rpc";
import type { ZCodeProtocolMessage } from "@spark/shared";
import { zcodeProtocolMessageSchema } from "@spark/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type {
  ZCodeProtocolTransport,
  ZCodeProtocolTransportClosedEvent,
} from "./zcodeProtocolTransport.js";
import {
  captureProcessGroupSnapshot,
  captureExitedRootDescendantsSnapshotAsync,
  captureProcessTreeSnapshotAsync,
  terminateProcessTree,
  terminateProcessTreeAndWait,
} from "#src/process/processTreeTerminator.js";
import type { ProcessTreeSnapshot } from "#src/process/processTreeTerminator.js";
import { AgentStderrCollector, EXIT_STDERR_DRAIN_MS } from "./agentStderrCollector.js";

interface SparkStdioTransportOptions {
  windowsRuntime?: WindowsRuntimeHost;
  onStderrLine?: (line: string) => void;
  ownedProcessGroupId?: number;
  ownedProcessStartedAtMs?: number;
}

const STDIO_EOF_EXIT_WAIT_MS = 1_800;
const DISPOSE_STDERR_DRAIN_MS = 3_250;
const E2E_COVERAGE_STDIO_EOF_EXIT_WAIT_MS = 5_000;
const PROCESS_TREE_FORCE_AFTER_MS = 2_000;
const processTreeLogger = createServiceLogger("spark-agent-process-tree");

export class SparkStdioTransport implements ZCodeProtocolTransport {
  readonly kind = "stdio" as const;

  private readonly messageEmitter = new Emitter<ZCodeProtocolMessage>();
  private readonly closeEmitter = new Emitter<ZCodeProtocolTransportClosedEvent>();
  private readonly stderrCollector: AgentStderrCollector;
  private readonly stdoutDecoder = new StringDecoder("utf8");
  // Fragments of the current unfinished line; joined only once on encountering LF, see the handleStdoutData comment.
  private stdoutPendingChunks: string[] = [];
  private stdoutFlushed = false;
  private readersDisposed = false;
  private disposed = false;
  private closed = false;
  private disposeAndWaitPromise: Promise<void> | undefined;
  private cleanupProcessTreeSnapshot: ProcessTreeSnapshot | undefined;
  private cleanupAttemptCount = 0;
  private childExitedAtMs: number | undefined;

  readonly onMessage = this.messageEmitter.event;
  readonly onClose = this.closeEmitter.event;

  constructor(
    private readonly child: ChildProcessWithoutNullStreams,
    private readonly options?: SparkStdioTransportOptions,
  ) {
    this.stderrCollector = new AgentStderrCollector(child.stderr, options?.onStderrLine);

    // Spark Protocol stdio frame boundaries recognize only LF. Node readline treats U+2028/U+2029
    // as newlines, and when model text contains such characters a legal JSON string is cut into half frames.
    child.stdout.on("data", this.handleStdoutData);
    child.stdout.once("end", this.handleStdoutEnd);
    child.stdout.once("close", this.handleStdoutEnd);
    child.stdin.on("error", (error) => this.handleStreamError("stdin", error));
    child.stdout.on("error", (error) => this.handleStreamError("stdout", error));
    const onRootExit = (code: number | null, signal: NodeJS.Signals | null) => {
      this.childExitedAtMs = Date.now();
      this.fireClose({ code, signal });
      this.disposeReaders();
      void this.waitForStderrDrain();
    };
    if (options?.windowsRuntime) options.windowsRuntime.onRootExit(onRootExit);
    else child.once("exit", onRootExit);
    child.once("error", (error) => {
      this.fireClose({ reason: error.message });
      this.disposeReaders();
      void this.waitForStderrDrain();
    });
  }

  async send(message: ZCodeProtocolMessage): Promise<void> {
    if (this.disposed || this.closed || this.child.killed || !this.child.stdin.writable) {
      throw new Error("Spark agent stdio transport is closed");
    }
    const frame = `${JSON.stringify(message)}\n`;
    await new Promise<void>((resolve, reject) => {
      this.child.stdin.write(frame, (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }

  dispose(): void {
    if (this.options?.windowsRuntime || process.platform === "win32") {
      void this.disposeAndWait().catch((error) =>
        processTreeLogger.warn("runtime Job cleanup incomplete", { error: String(error) }),
      );
      return;
    }
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.disposeLocalResources();
    void this.stderrCollector.waitForDrain(DISPOSE_STDERR_DRAIN_MS);
    if (!this.hasChildExited()) {
      // On POSIX the agent wrapper may keep spawning runtime/MCP child processes,
      // and killing only the parent process leaves descendant processes behind or briefly locks the workspace cwd.
      const ownedProcessGroupId = this.options?.ownedProcessGroupId;
      terminateProcessTree(this.child, ownedProcessGroupId ? { ownedProcessGroupId } : {});
    }
  }

  disposeAndWait(options?: { deadlineAtMs?: number }): Promise<void> {
    if (!this.disposeAndWaitPromise) {
      const inFlight = this.disposeAndWaitOnce(options?.deadlineAtMs).finally(() => {
        if (this.disposeAndWaitPromise === inFlight) {
          this.disposeAndWaitPromise = undefined;
        }
      });
      this.disposeAndWaitPromise = inFlight;
    }
    return this.disposeAndWaitPromise;
  }

  waitForStderrDrain(): Promise<void> {
    return this.stderrCollector.waitForDrain();
  }

  private async disposeAndWaitOnce(deadlineAtMs?: number): Promise<void> {
    if (!this.disposed) {
      this.disposed = true;
      this.disposeLocalResources();
    }
    if (this.options?.windowsRuntime) {
      const deadline = deadlineAtMs ?? Date.now() + DISPOSE_STDERR_DRAIN_MS;
      await this.options.windowsRuntime.close(deadline);
      await this.stderrCollector.waitForDrain(
        Math.max(0, Math.min(EXIT_STDERR_DRAIN_MS, deadline - Date.now())),
      );
      return;
    }
    this.cleanupAttemptCount += 1;
    const cleanupStartedAtMs = Date.now();
    const forceBudgetMs = this.cleanupAttemptCount > 1 ? 0 : PROCESS_TREE_FORCE_AFTER_MS;
    if (process.platform === "win32")
      throw new Error("Windows CLI cleanup requires a runtime Job owner");
    this.cleanupProcessTreeSnapshot ??= await this.captureCleanupSnapshot();
    const processTreeSnapshot = this.cleanupProcessTreeSnapshot;
    if (!this.hasChildExited()) {
      // The normal exit boundary of app-server --stdio is stdin EOF. Directly taskkill-ing
      // the process tree both skips the agent's own shutdown and makes the host wait a fixed force-kill fallback window.
      // Here first ask the protocol entry to wind down naturally; if there is no response for a short time, fall to the process-tree fallback, still guaranteeing no child process is left.
      this.requestStdioClose();
      // The POSIX coverage CLI bundle carries a full source map and starts/winds down slower than the release package, so the disk-write grace is kept.
      const configuredEofWaitMs =
        process.env.SPARK_E2E_COVERAGE === "1"
          ? E2E_COVERAGE_STDIO_EOF_EXIT_WAIT_MS
          : STDIO_EOF_EXIT_WAIT_MS;
      await this.waitForChildExit(configuredEofWaitMs);
    }
    // When the app closes the host must wait for the process tree's SIGTERM/SIGKILL fallback to finish;
    // even if the root child already exited within the EOF window, descendants must be reclaimed with the pre-saved snapshot.
    const terminationResult = await terminateProcessTreeAndWait(this.child, {
      ...(this.options?.ownedProcessGroupId
        ? { ownedProcessGroupId: this.options.ownedProcessGroupId }
        : {}),
      ...(this.options?.ownedProcessStartedAtMs
        ? {
            ownedProcessStartedAtMs: this.options.ownedProcessStartedAtMs,
            ownedProcessExitedAtMs: this.childExitedAtMs ?? Date.now(),
          }
        : {}),
      ...(processTreeSnapshot ? { snapshot: processTreeSnapshot } : {}),
      log: processTreeLogger,
      // If the previous cleanup reported leftovers, the final app-quit retry must not wait for the full
      // graceful window again; go straight to force, to stay within the exit budget main gives the Host.
      forceAfterMs: Math.max(forceBudgetMs - (Date.now() - cleanupStartedAtMs), 0),
    });
    const remainingPids = terminationResult.remainingPids;
    await this.stderrCollector.waitForDrain();
    if (remainingPids.length > 0) {
      processTreeLogger.warn("runtime process tree cleanup incomplete", {
        pid: this.child.pid,
        durationMs: Date.now() - cleanupStartedAtMs,
        remainingPids,
      });
      // Writing only a warning and treating cleanup as successful would make the manager release ownership right away,
      // and app quit could no longer handle the leftovers. Here leftovers are promoted to a failure and the snapshot is kept for the final retry.
      throw new Error(
        `runtime process tree cleanup incomplete; remaining pid=${[...new Set(remainingPids)].join(",")}`,
      );
    }
  }

  private readonly handleStdoutData = (chunk: Buffer | string): void => {
    if (this.closed) {
      return;
    }
    // Bug cause: the old implementation did `stdoutBuffer += chunk` and then indexOf("\n") over the whole buffer, so every 64KB
    // chunk made V8 flatten the cons string and scan from the start; for a single-line frame of length n the total cost is O(n^2).
    // The session/read of a task index resync returns one line of a ~15MB full snapshot; measured within 30s,
    // 95MB of real stdout produced 9.4GB of flattened allocations, Host CPU at 100% and RSS soaring to 1.5-1.9GB.
    // Fix: look for LF only in the new chunk, keep the unfinished part in a fragment array, and join once when framing, for linear cost.
    const text = typeof chunk === "string" ? chunk : this.stdoutDecoder.write(chunk);
    this.consumeStdoutText(text);
  };

  private readonly handleStdoutEnd = (): void => {
    if (this.stdoutFlushed) {
      return;
    }
    this.stdoutFlushed = true;
    this.stdoutPendingChunks.push(this.stdoutDecoder.end());
    const trailing = this.stdoutPendingChunks.join("");
    this.stdoutPendingChunks = [];
    if (trailing.length > 0 && !this.closed) {
      this.handleStdoutFrame(trailing);
    }
    this.fireClose({ reason: "stdout_closed" });
  };

  private consumeStdoutText(text: string): void {
    let start = 0;
    let newlineIndex = text.indexOf("\n", start);
    while (newlineIndex >= 0) {
      this.stdoutPendingChunks.push(text.slice(start, newlineIndex));
      const frame = this.stdoutPendingChunks.join("");
      this.stdoutPendingChunks = [];
      start = newlineIndex + 1;
      this.handleStdoutFrame(frame);
      if (this.closed) {
        return;
      }
      newlineIndex = text.indexOf("\n", start);
    }
    if (start < text.length) {
      this.stdoutPendingChunks.push(text.slice(start));
    }
  }

  private handleStdoutFrame(frame: string): void {
    const line = frame.endsWith("\r") ? frame.slice(0, -1) : frame;
    if (line.trim().length === 0) {
      return;
    }
    try {
      const parsed = zcodeProtocolMessageSchema.parse(JSON.parse(line));
      // Protocol frame dispatch used to query the system process table synchronously, and at telemetry/streaming peaks this blocked
      // the Host event loop and left the subagent panel with no output. The runtime data plane only parses and forwards;
      // the full process-tree query stays strictly at the dispose cleanup boundary.
      this.messageEmitter.fire(parsed);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.fireClose({ reason: `protocol_parse_error: ${reason}` });
    }
  }

  private handleStreamError(stream: "stdin" | "stdout", error: Error): void {
    // After a remote WSL/SSH agent exits immediately, the host may still be writing a protocol request that is not yet complete.
    // Node's stdin write callback rejects, but the underlying Socket additionally fires an error event; without a long-lived listener,
    // zcode-server would crash directly on the unhandled EPIPE, and the UI would see only a remote connection drop instead of a protocol request failure.
    // Here a stream error is treated as the transport being closed, preventing further writes to the dead agent.
    this.fireClose({ reason: `${stream}_error: ${error.message}` });
  }

  private fireClose(event: ZCodeProtocolTransportClosedEvent): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.closeEmitter.fire(event);
  }

  private disposeReaders(): void {
    if (this.readersDisposed) {
      return;
    }
    this.readersDisposed = true;
    this.child.stdout.off("data", this.handleStdoutData);
    this.child.stdout.off("end", this.handleStdoutEnd);
    this.child.stdout.off("close", this.handleStdoutEnd);
    this.child.stdout.resume();
  }

  private disposeLocalResources(): void {
    this.disposeReaders();
    this.messageEmitter.dispose();
    this.closeEmitter.dispose();
  }

  private requestStdioClose(): void {
    if (this.child.stdin.destroyed || !this.child.stdin.writable) {
      return;
    }
    try {
      this.child.stdin.once("error", () => undefined);
      this.child.stdin.end();
    } catch {
      // The agent may exit exactly during disposeAndWait; with stdin already half-closed the EOF request fails;
      // the failure must not interrupt the later process-tree fallback, otherwise the close path may again leave runtime leftovers.
    }
  }

  private waitForChildExit(timeoutMs: number): Promise<void> {
    if (this.hasChildExited()) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = () => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        this.child.off?.("exit", settle);
        resolve();
      };
      this.child.once("exit", settle);
      timer = setTimeout(settle, timeoutMs);
      timer.unref?.();
    });
  }

  private hasChildExited(): boolean {
    return this.child.exitCode !== null || this.child.signalCode !== null;
  }

  private async captureCleanupSnapshot(): Promise<ProcessTreeSnapshot | undefined> {
    if (!this.hasChildExited()) {
      const liveTree = await captureProcessTreeSnapshotAsync(this.child, {
        log: processTreeLogger,
      });
      if (liveTree) return liveTree;
    }
    const processGroupId = this.options?.ownedProcessGroupId;
    if (processGroupId) return captureProcessGroupSnapshot(processGroupId);
    return await captureExitedRootDescendantsSnapshotAsync(this.child.pid ?? 0, {
      log: processTreeLogger,
      ownedProcessStartedAtMs: this.options?.ownedProcessStartedAtMs,
      ownedProcessExitedAtMs: this.childExitedAtMs ?? Date.now(),
    });
  }
}
