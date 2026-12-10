import {
  forgeProtocolMethods,
  sessionLifecycleParamsSchema,
  sessionLifecycleActivationParamsSchema,
  sparkRuntimeCapabilitiesSchema,
  type SparkWorkspaceRef,
  sessionLifecycleSnapshotSchema,
  sessionLifecycleResultSchema,
} from "@spark/shared";
import { SparkStorageStartupGate } from "#src/spark-agent/forgeStorageStartupGate.js";
import { Emitter } from "@spark/rpc";
import { sparkPluginStartupDegradedSchema, forgeProtocolNotifications } from "@spark/shared";
import type { IDisposable } from "@spark/rpc";
import type {
  ForgeProtocolMethod,
  ForgeProtocolNotification,
  ForgeProtocolRequest,
  ForgeProtocolRequestId,
  ForgeProtocolTrace,
} from "@spark/shared";
import type { V4Method } from "@spark/shared/forge-protocol-v4";
import type { z } from "zod";
import type { ForgeProtocolTransport } from "./forgeProtocolTransport.js";

/** Method names the client may send: the old forgeProtocolMethods + v4/* (coexisting since M3, converged to v4 in M5 wave 2). */
export type ForgeProtocolClientMethod = ForgeProtocolMethod | V4Method;

interface ForgeProtocolClientOptions {
  requireStorageStartup?: boolean;
  requestTimeoutMs?: number;
}

export interface ForgeProtocolRequestTimeoutEvent {
  method: ForgeProtocolClientMethod;
  requestId: ForgeProtocolRequestId;
  timeoutMs: number;
}

interface PendingRequest<T> {
  method: string;
  observation: boolean;
  timeout: ReturnType<typeof setTimeout>;
  resumeTimeout: () => void;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
  /** On dispose bulk rejection, attach a no-op catch here, to prevent 'cancel counted as unhandled' (see rejectAll). */
  promise?: Promise<T>;
  resultSchema?: z.ZodType<T>;
  cleanupAbort?: () => void;
}

interface ForgeProtocolClientRequestOptions {
  /** A single-session operation timeout must not unilaterally reclaim the whole workspace; the backend still holds the operation and it can be queried separately. */
  invalidateConnectionOnTimeout?: boolean;
  /** Observation must not take part in runtime health judgment or business idle renewal; the default keeps business request semantics. */
  lifecycle?: "operation" | "observation";
  signal?: AbortSignal;
  trace?: ForgeProtocolTrace;
  timeoutMs?: number;
}

export const DEFAULT_SPARK_PROTOCOL_REQUEST_TIMEOUT_MS = 3 * 60_000;

class ForgeProtocolClientError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "ForgeProtocolClientError";
  }
}

export class ForgeProtocolRequestTimeoutError extends Error {
  constructor(
    readonly method: ForgeProtocolClientMethod,
    readonly requestId: ForgeProtocolRequestId,
    readonly timeoutMs: number,
  ) {
    super(`Forge Protocol request timed out: ${method}`);
    this.name = "ForgeProtocolRequestTimeoutError";
  }
}

export class ForgeProtocolClient implements IDisposable {
  /** Communicates with the CLI lifecycle owner of a connected workspace; this entry neither starts nor restarts the whole process. */
  readonly sessionLifecycle = {
    getState: (sessionId: string) =>
      this.request(
        forgeProtocolMethods.sessionLifecycleGetState,
        sessionLifecycleParamsSchema.parse({ sessionId }),
        sessionLifecycleSnapshotSchema,
        { lifecycle: "observation" },
      ),
    ensureReady: (sessionId: string, workspace?: SparkWorkspaceRef) =>
      this.requestSessionActivation(
        forgeProtocolMethods.sessionLifecycleEnsureReady,
        sessionId,
        workspace,
      ),
    stop: async (sessionId: string): Promise<void> => {
      await this.request(
        forgeProtocolMethods.sessionLifecycleStop,
        sessionLifecycleParamsSchema.parse({ sessionId }),
        sessionLifecycleResultSchema,
        { invalidateConnectionOnTimeout: false },
      );
    },
    restart: (sessionId: string, workspace?: SparkWorkspaceRef) =>
      this.requestSessionActivation(
        forgeProtocolMethods.sessionLifecycleRestart,
        sessionId,
        workspace,
      ),
  };

  private async requestSessionActivation(
    method:
      | typeof forgeProtocolMethods.sessionLifecycleEnsureReady
      | typeof forgeProtocolMethods.sessionLifecycleRestart,
    sessionId: string,
    workspace?: SparkWorkspaceRef,
  ) {
    if (workspace) {
      // The strict arguments of an old CLI do not accept workspace; we cannot fall back to a restart that loses ownership, nor restart the whole process.
      const capabilities = await this.request(
        forgeProtocolMethods.runtimeCapabilities,
        {},
        sparkRuntimeCapabilitiesSchema,
        // A capability query is an observation request, and a wait timeout must not evict the shared CLI connection.
        { lifecycle: "observation" },
      );
      if (!capabilities.sessionLifecycleWorkspace)
        throw new Error("fault.sessionLifecycle.unsupported");
    }
    return this.request(
      method,
      sessionLifecycleActivationParamsSchema.parse({ sessionId, workspace }),
      sessionLifecycleResultSchema,
      { invalidateConnectionOnTimeout: false },
    );
  }

  readonly storageStartup: SparkStorageStartupGate;
  private readonly pending = new Map<string, PendingRequest<unknown>>();
  private readonly notificationEmitter = new Emitter<ForgeProtocolNotification>();
  private readonly requestEmitter = new Emitter<ForgeProtocolRequest>();
  private readonly requestTimeoutEmitter = new Emitter<ForgeProtocolRequestTimeoutEvent>();
  // Triggered when business requests drop to zero; a finished observation must not extend the life of the observed process.
  private readonly pendingDrainedEmitter = new Emitter<void>();
  private readonly closeEmitter = new Emitter<void>();
  private readonly disposables: IDisposable[] = [];
  private nextRequestId = 1;
  private disposed = false;
  private readonly requestTimeoutMs: number;

  /**
   * Whether the client has been disposed (true after the process is reclaimed / the transport is closed).
   * A caller (such as getClient reusing an active entry) must check this flag before reuse,
   * to avoid sending requests to a client that the processManager has reclaimed but whose onClose has not yet fired,
   * otherwise it would immediately throw 'Spark Protocol client is disposed'.
   */
  get isDisposed(): boolean {
    return this.disposed;
  }

  readonly onNotification = this.notificationEmitter.event;
  /** The degraded projection of the current connection; a new connection of a new process naturally resets it, and it is not saved across processes. */
  pluginStartupDegraded = false;
  readonly onRequest = this.requestEmitter.event;
  readonly onRequestTimeout = this.requestTimeoutEmitter.event;
  readonly onPendingRequestsDrained = this.pendingDrainedEmitter.event;
  readonly onClose = this.closeEmitter.event;

  /** The number of requests that have not yet received a response. */
  get pendingRequestCount(): number {
    return this.pending.size;
  }

  get pendingOperationRequestCount(): number {
    let count = 0;
    for (const pending of this.pending.values()) if (!pending.observation) count += 1;
    return count;
  }

  constructor(
    private readonly transport: ForgeProtocolTransport,
    options?: ForgeProtocolClientOptions,
  ) {
    this.storageStartup = new SparkStorageStartupGate(options?.requireStorageStartup ?? false);
    this.requestTimeoutMs = options?.requestTimeoutMs ?? DEFAULT_SPARK_PROTOCOL_REQUEST_TIMEOUT_MS;
    this.disposables.push(
      transport.onMessage((message) => this.handleMessage(message)),
      transport.onClose((event) => {
        this.storageStartup.dispose();
        const suffix = event.reason ? `: ${event.reason}` : "";
        this.rejectAll(new Error(`Spark agent transport closed${suffix}`));
        this.closeEmitter.fire();
      }),
    );
  }

  get transportKind() {
    return this.transport.kind;
  }

  /**
   * Non-async wrapper (CR comment): the caller holds the Promise returned by this method, and when the async implementation's internal
   * resultPromise propagates a rejection through return, the outer Promise takes part in unhandledRejection judgment independently.
   * The no-op catch must be attached at the creation point of the final returned object, to cover the timing window between a dispose/transport close bulk rejection
   * and the caller attaching .catch(). This handler affects only the unhandled judgment and does not change
   * the propagation of the rejection to real awaiters; the cost is that when a fire-and-forget caller forgets to attach a catch there is no longer
   * unhandled noise to expose it, an acceptable tradeoff (every void call site in the repo carries its own catch).
   */
  request<T = unknown>(
    method: ForgeProtocolClientMethod,
    params?: unknown,
    resultSchema?: z.ZodType<T>,
    options?: ForgeProtocolClientRequestOptions,
  ): Promise<T> {
    const requestPromise = this.requestImpl(method, params, resultSchema, options);
    void requestPromise.catch(() => undefined);
    return requestPromise;
  }

  private async requestImpl<T = unknown>(
    method: ForgeProtocolClientMethod,
    params?: unknown,
    resultSchema?: z.ZodType<T>,
    options?: ForgeProtocolClientRequestOptions,
  ): Promise<T> {
    this.assertNotDisposed();
    // Do not create the request/start the watchdog first; enter the original protocol request lifecycle only after a real COMMIT.
    if (this.storageStartup.isWaiting) await this.storageStartup.wait(options?.signal);
    this.assertNotDisposed();
    options?.signal?.throwIfAborted();
    const id = this.nextRequestId++;
    const requestKey = String(id);
    const requestTimeoutMs = options?.timeoutMs ?? this.requestTimeoutMs;
    const observation = options?.lifecycle === "observation";

    const resultPromise = new Promise<T>((resolve, reject) => {
      const expire = () => {
        const pending = this.pending.get(requestKey);
        pending?.cleanupAbort?.();
        this.deletePending(requestKey);
        const error = new ForgeProtocolRequestTimeoutError(method, id, requestTimeoutMs);
        // When the child process is still alive but the protocol event loop is unresponsive, timing out only a single request is not enough:
        // the process manager still reuses this stale client, so later requests such as plugins/list get stuck in the timeout window one after another.
        // The timeout event throws the fact that 'the connection is no longer trusted' up to the owner, and the owner is responsible for evicting the process.
        // A short timeout of a resource query only means no data this round, and must not be escalated into a fault reclaim of the whole Agent.
        if (!observation && options?.invalidateConnectionOnTimeout !== false) {
          this.requestTimeoutEmitter.fire({ method, requestId: id, timeoutMs: requestTimeoutMs });
        }
        reject(error);
      };
      const timeout = setTimeout(expire, requestTimeoutMs);

      const abortHandler = () => {
        const pending = this.pending.get(requestKey);
        if (!pending) return;
        clearTimeout(pending.timeout);
        pending.cleanupAbort?.();
        this.deletePending(requestKey);
        const reason = options?.signal?.reason;
        reject(
          reason instanceof Error ? reason : new DOMException("Request aborted", "AbortError"),
        );
      };
      const pending: PendingRequest<T> = {
        method,
        observation,
        timeout,
        resumeTimeout: () => {
          pending.timeout = setTimeout(expire, requestTimeoutMs);
        },
        resolve: resolve as (value: unknown) => void,
        reject,
        // Bug postmortem: the executor here once referenced the outer resultPromise directly, triggering a TDZ
        // ReferenceError (the executor runs synchronously before the const assignment completes), thrown on every request.
        // The promise binding is deferred until after new Promise returns.
        resultSchema,
        cleanupAbort: () => options?.signal?.removeEventListener("abort", abortHandler),
      };
      this.pending.set(requestKey, pending as PendingRequest<unknown>);
      if (options?.signal?.aborted) {
        abortHandler();
      } else {
        options?.signal?.addEventListener("abort", abortHandler, { once: true });
      }
    });

    // pending.set inside the executor has already completed synchronously; here resultPromise is ready, and it is bound additionally for
    // rejectAll to apply the no-op catch for dispose bulk rejection. In the synchronous abort scenario pending has already been
    // deleted, get returns undefined, and it is safely skipped.
    const registeredPending = this.pending.get(requestKey);
    if (registeredPending) {
      registeredPending.promise = resultPromise;
    }

    // A request cancelled before sending must not keep writing to the transport; otherwise the server would run a model task that the client has already
    // abandoned and cannot receive a response for.
    if (!this.pending.has(requestKey)) {
      return resultPromise;
    }

    try {
      await this.transport.send({
        id,
        method,
        params,
        ...(options?.trace ? { trace: options.trace } : {}),
      });
    } catch (error) {
      const pending = this.pending.get(requestKey);
      if (pending) {
        clearTimeout(pending.timeout);
        pending.cleanupAbort?.();
        this.deletePending(requestKey);
      }
      throw error;
    }

    return resultPromise;
  }

  async notify(method: ForgeProtocolClientMethod, params?: unknown): Promise<void> {
    this.assertNotDisposed();
    await this.transport.send({ method, params });
  }

  async respond(id: ForgeProtocolRequestId, result: unknown): Promise<void> {
    this.assertNotDisposed();
    await this.transport.send({ id, result });
  }

  async respondError(
    id: ForgeProtocolRequestId,
    error: { code: number; message: string; data?: unknown },
  ): Promise<void> {
    this.assertNotDisposed();
    await this.transport.send({ id, error });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.disposeLocalResources();
    this.transport.dispose();
  }

  async disposeAndWait(options?: { deadlineAtMs?: number }): Promise<void> {
    const wasDisposed = this.disposed;
    if (!wasDisposed) {
      this.disposed = true;
      this.disposeLocalResources();
    }
    if (this.transport.disposeAndWait) {
      await this.transport.disposeAndWait(options);
      return;
    }
    if (!wasDisposed) {
      this.transport.dispose();
    }
  }

  private handleMessage(message: unknown): void {
    if (!message || typeof message !== "object") {
      return;
    }

    if ("result" in message && "id" in message) {
      this.resolveResponse(
        (message as { id: ForgeProtocolRequestId; result: unknown }).id,
        (message as { result: unknown }).result,
      );
      return;
    }

    if ("error" in message && "id" in message) {
      const errorMessage = message as {
        id: ForgeProtocolRequestId;
        error: { code: number; message: string; data?: unknown };
      };
      this.rejectResponse(
        errorMessage.id,
        new ForgeProtocolClientError(
          errorMessage.error.message,
          errorMessage.error.code,
          errorMessage.error.data,
        ),
      );
      return;
    }

    if ("method" in message && "id" in message) {
      this.requestEmitter.fire(message as ForgeProtocolRequest);
      return;
    }

    if ("method" in message) {
      if (
        message.method === forgeProtocolNotifications.pluginStartupDegraded &&
        sparkPluginStartupDegradedSchema.safeParse((message as ForgeProtocolNotification).params)
          .success
      ) {
        this.pluginStartupDegraded = true;
      }
      if (
        message.method === "startup/storageState" &&
        this.storageStartup.accept((message as ForgeProtocolNotification).params)
      ) {
        // Custom/old deployment commands cannot declare capabilities in advance; the first request may already be sent. Only the first legal startup frame
        // can pause these timers, and they resume after ready; the terminal state of that process cannot be renewed again by later notifications.
        for (const pending of this.pending.values()) {
          clearTimeout(pending.timeout);
          if (this.storageStartup.snapshot?.phase === "ready") pending.resumeTimeout();
        }
        if (this.storageStartup.snapshot?.phase === "failed") {
          this.rejectAll(
            new Error(`SQLite startup failed: ${this.storageStartup.snapshot.errorCode}`),
          );
        }
      }
      this.notificationEmitter.fire(message as ForgeProtocolNotification);
    }
  }

  private resolveResponse(id: ForgeProtocolRequestId, result: unknown): void {
    const requestKey = String(id);
    const pending = this.pending.get(requestKey);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timeout);
    pending.cleanupAbort?.();
    this.deletePending(requestKey);

    try {
      const parsed = pending.resultSchema ? pending.resultSchema.parse(result) : result;
      pending.resolve(parsed);
    } catch (error) {
      pending.reject(
        error instanceof Error
          ? error
          : new Error(`Forge Protocol response parse failed: ${pending.method}`),
      );
    }
  }

  private rejectResponse(id: ForgeProtocolRequestId, error: Error): void {
    const requestKey = String(id);
    const pending = this.pending.get(requestKey);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timeout);
    pending.cleanupAbort?.();
    this.deletePending(requestKey);
    pending.reject(error);
  }

  private rejectAll(error: Error): void {
    const hadPending = this.pendingOperationRequestCount > 0;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.cleanupAbort?.();
      // Bug cause: a dispose bulk rejection happens outside the caller's await (such as dispose racing with an in-flight observation long poll),
      // and the rejection is judged an unhandledRejection before any handling by the caller (a vitest run-level failure, and in production
      // equivalent to an unhandled-rejection crash). The rejection caused by dispose means 'cancel', so a no-op catch is attached first here;
      // real awaiters still receive that rejection as usual, and the timeout/abort paths are unaffected and reported as usual.
      void pending.promise?.catch(() => undefined);
      pending.reject(error);
    }
    this.pending.clear();
    if (hadPending && !this.disposed) {
      this.pendingDrainedEmitter.fire();
    }
  }

  private deletePending(requestKey: string): void {
    const pending = this.pending.get(requestKey);
    if (!this.pending.delete(requestKey)) {
      return;
    }
    if (!pending?.observation && this.pendingOperationRequestCount === 0 && !this.disposed) {
      this.pendingDrainedEmitter.fire();
    }
  }

  private disposeLocalResources(): void {
    this.rejectAll(new Error("Forge Protocol client disposed"));
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    this.disposables.length = 0;
    this.storageStartup.dispose();
    this.notificationEmitter.dispose();
    this.requestEmitter.dispose();
    this.requestTimeoutEmitter.dispose();
    this.pendingDrainedEmitter.dispose();
    this.closeEmitter.dispose();
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error("Forge Protocol client is disposed");
    }
  }
}
