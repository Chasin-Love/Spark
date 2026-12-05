import type {
  ZCodeProtocolError,
  ZCodeProtocolMessage,
  ZCodeProtocolNotification,
  ZCodeProtocolRequest,
  ZCodeProtocolRequestId,
  ZCodeProtocolResponse,
} from "@spark/shared";
import {
  networkCaptureControlSchema,
  zcodeProtocolMessageSchema,
  zcodeProtocolMethods,
  zcodeProtocolNotifications,
} from "@spark/shared";
import { V4_METHODS } from "@spark/shared/zcode-protocol-v4";
import type { Logger } from "@spark/contracts";

type ZCodeProtocolOutgoingMessage =
  | ZCodeProtocolError
  | ZCodeProtocolNotification
  | ZCodeProtocolRequest
  | ZCodeProtocolResponse;

type ZCodeProtocolMessageHandler = (
  message: ZCodeProtocolMessage,
) => Promise<ZCodeProtocolOutgoingMessage | undefined>;

const PROTOCOL_EOF_DRAIN_MS = 100;
// The lifecycle is serialized by the session owner itself. Queued behind a long request, a query cannot see starting/stopping,
// and startups of different sessions would be locked by the whole workspace queue.
const SESSION_LIFECYCLE_CONCURRENT_METHODS = new Set<string>([
  // V4 admission/recovery already has a session owner; full-connection serialization would let A initialization block B stopping and subscribing.
  V4_METHODS.command,
  V4_METHODS.conversationSubscribe,
  V4_METHODS.commandsQuery,
  zcodeProtocolMethods.sessionLifecycleGetState,
  zcodeProtocolMethods.sessionLifecycleEnsureReady,
  zcodeProtocolMethods.sessionLifecycleStop,
  zcodeProtocolMethods.sessionLifecycleRestart,
]);
// Plugin read requests are handled on arrival, not queued behind install/update. The describe branch writing manifests carries its own storage lock;
// list/overview are synchronous handlers that never yield the event loop mid-execution, and seed writes to disk only when content changes,
// so they cannot interleave with an install read-modify-write across awaits.
const PLUGIN_READ_IMMEDIATE_METHODS = new Set<string>([
  zcodeProtocolMethods.pluginsDescribe,
  zcodeProtocolMethods.pluginsList,
  zcodeProtocolMethods.pluginsOverview,
  // A read-only query of extension settings.get; queued behind an install, extension activation would wait for the whole install.
  zcodeProtocolMethods.pluginsReadUserOptions,
  // `@` panel candidates trigger per keystroke and are read-only; queueing would lag candidates behind typing.
  zcodeProtocolMethods.pluginsMentionItems,
]);
// MCP App requests are isolated by instance credentials and callId; made to wait for completion together with ordinary commands,
// uiCallTool would block its own cancel/close, deadlocking the real stdio chain.
const MCP_APP_CONCURRENT_METHODS = new Set<string>([
  zcodeProtocolMethods.mcpReadResource,
  zcodeProtocolMethods.mcpUiOpenInstance,
  zcodeProtocolMethods.mcpUiCloseInstance,
  zcodeProtocolMethods.mcpUiValidateInstance,
  zcodeProtocolMethods.mcpUiCallTool,
  zcodeProtocolMethods.mcpUiSampling,
  zcodeProtocolMethods.mcpUiCancelSampling,
  zcodeProtocolMethods.mcpUiCancelCall,
  zcodeProtocolMethods.mcpUiReadResource,
  zcodeProtocolMethods.mcpUiListResources,
  zcodeProtocolMethods.mcpUiListResourceTemplates,
  zcodeProtocolMethods.mcpUiSubscribeResource,
  zcodeProtocolMethods.mcpUiUnsubscribeResource,
  zcodeProtocolMethods.mcpUiRegisterAppTools,
  zcodeProtocolMethods.mcpUiUnregisterAppTools,
  zcodeProtocolMethods.mcpUiClaimAppToolCall,
  zcodeProtocolMethods.mcpUiResolveAppToolCall,
]);

interface ZCodeProtocolNdjsonConnectionOptions {
  signal?: AbortSignal;
  clearPostResponseMessages?: () => void;
  handleMessage: ZCodeProtocolMessageHandler;
  input: NodeJS.ReadableStream;
  logger?: Logger;
  onTransportClosed?: (error: Error) => void;
  output: NodeJS.WritableStream;
  takePostResponseMessages?: (
    requestId: ZCodeProtocolRequestId,
  ) => readonly ZCodeProtocolOutgoingMessage[];
  takePostResponseBatch?: (requestId: ZCodeProtocolRequestId) => {
    readonly messages: readonly ZCodeProtocolOutgoingMessage[];
    commit(): boolean;
  } | null;
}

export class ZCodeProtocolNdjsonConnection {
  private buffer = "";
  private processing: Promise<void> = Promise.resolve();
  private readonly presentationReads = new Set<Promise<void>>();
  private lastQueuedMessageStarted: Promise<void> = Promise.resolve();
  private readonly closedPromise: Promise<void>;
  private resolveClosed!: () => void;
  private rejectClosed!: (error: Error) => void;
  private terminal = false;
  private transportCloseNotified = false;
  private draining = false;
  private drainTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: ZCodeProtocolNdjsonConnectionOptions) {
    this.closedPromise = new Promise((resolve, reject) => {
      this.resolveClosed = resolve;
      this.rejectClosed = reject;
    });
  }

  start(): void {
    this.options.input.on("data", this.onData);
    this.options.input.once("end", this.onClose);
    this.options.input.once("close", this.onClose);
    this.options.input.on("error", this.onError);
    this.options.output.on("error", this.onError);
    this.options.signal?.addEventListener("abort", this.onAbort, { once: true });
    if (this.options.signal?.aborted) this.onAbort();
  }

  waitForClose(): Promise<void> {
    return this.closedPromise;
  }

  send(message: ZCodeProtocolOutgoingMessage): void {
    if (this.terminal) return;
    // Observations are droppable; they must not accumulate unboundedly under stdout backpressure or crowd out business protocol output.
    if (
      "method" in message &&
      message.method === zcodeProtocolNotifications.processNetworkRequests &&
      ((this.options.output as NodeJS.WritableStream & { writableLength?: number })
        .writableLength ?? 0) >=
        256 * 1024
    )
      return;
    try {
      this.options.output.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.onError(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private readonly onData = (chunk: Buffer | string): void => {
    if (this.terminal || this.draining) return;
    this.buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    let newlineIndex = this.buffer.indexOf("\n");
    while (newlineIndex >= 0) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        this.dispatchLine(line);
      }
      newlineIndex = this.buffer.indexOf("\n");
    }
  };

  private readonly onClose = (): void => {
    if (this.terminal || this.draining) return;
    const trailing = this.buffer.trim();
    if (trailing.length > 0) {
      this.dispatchLine(trailing);
      this.buffer = "";
    }
    this.draining = true;
    this.notifyTransportClosed(new Error("ZCode Protocol client connection closed"));
    // EOF keeps short-request half-close responses, but a hung handler must not keep the process alive forever.
    this.drainTimer = setTimeout(() => this.finish(), PROTOCOL_EOF_DRAIN_MS);
    void Promise.all([this.processing, ...this.presentationReads]).then(
      () => this.finish(),
      (error: Error) => this.fail(error),
    );
  };

  private readonly onAbort = (): void => {
    this.notifyTransportClosed(new Error("ZCode Protocol runtime stopping"));
    this.finish();
  };

  private readonly onError = (error: Error): void => {
    this.notifyTransportClosed(error);
    this.fail(error);
  };

  private notifyTransportClosed(error: Error): void {
    if (this.transportCloseNotified) return;
    this.transportCloseNotified = true;
    this.options.onTransportClosed?.(error);
  }

  private finish(): void {
    if (this.terminal) return;
    this.terminal = true;
    this.detachInput();
    this.options.clearPostResponseMessages?.();
    this.resolveClosed();
  }

  private fail(error: Error): void {
    if (this.terminal) return;
    this.terminal = true;
    this.notifyTransportClosed(error);
    this.detachInput();
    this.options.clearPostResponseMessages?.();
    this.rejectClosed(error);
  }

  private detachInput(): void {
    if (this.drainTimer) clearTimeout(this.drainTimer);
    this.options.input.off("data", this.onData);
    this.options.input.off("end", this.onClose);
    this.options.input.off("close", this.onClose);
    this.options.signal?.removeEventListener("abort", this.onAbort);
    // The error listener is kept until the stream itself ends, absorbing late stream errors already queued into the event loop.
  }

  private dispatchLine(line: string): void {
    if (this.terminal) return;
    const message = this.decodeLine(line);
    if (!message) {
      return;
    }
    if (
      !("id" in message) &&
      "method" in message &&
      message.method === zcodeProtocolMethods.processNetworkCapture
    ) {
      // Start/stop is process-observation control: it waits for no running generation task and enters no CommandInbox.
      if (networkCaptureControlSchema.safeParse(message.params).success) {
        void this.handleMessage(message).catch(() => {
          /* An observation failure does not close the business connection. */
        });
      }
      return;
    }
    if ("id" in message && ("result" in message || "error" in message)) {
      // An Agent registers the pending response synchronously before firing a reverse request.
      // If a response waited for "the last queued request to start", later ordinary requests would push the wait point behind the current long request,
      // forming the deadlock "the current request waits for the response, the response waits for later requests".
      void this.handleMessage(message).catch((error: unknown) => {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      });
      return;
    }
    if (
      "id" in message &&
      "method" in message &&
      (PLUGIN_READ_IMMEDIATE_METHODS.has(message.method) ||
        SESSION_LIFECYCLE_CONCURRENT_METHODS.has(message.method))
    ) {
      // Bugfix: plugin details and list once sat in the serial queue - opening details during an A install download stuck at component loading,
      // and a new right tab (a new store first loading list/overview) stuck at the skeleton screen. Read requests depend on no prior requests
      // execution result, so they do not wait for lastQueuedMessageStarted either: otherwise B queued behind A would still wait for A to finish.
      void this.handleMessage(message).catch((error: unknown) => {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      });
      return;
    }
    if (this.shouldBypassProcessingQueue(message)) {
      // A stop/cancel control must wait for the ordinary request ahead of it to truly enter its handler and build its abort
      // controller, then overtake that requests async execution; deferring only one microtask round would make the control request a no-op early.
      void this.lastQueuedMessageStarted
        .then(() => this.handleMessage(message))
        .catch((error: unknown) => {
          this.fail(error instanceof Error ? error : new Error(String(error)));
        });
      return;
    }
    if (
      "id" in message &&
      "method" in message &&
      message.method === zcodeProtocolMethods.workspaceReadPresentation
    ) {
      // Root cause: plugin discovery in the command catalog held the ordinary queue, and later Provider refreshes plus the history subscriptions depending on them all waited.
      // A read still waits for already-received earlier config updates to finish, but their completion no longer blocks later requests; the Provider FIFO is unchanged.
      // The in-flight set is only for EOF draining; post-terminal pending/late reads are intercepted by the handleMessage terminal check.
      const reading = this.processing.then(() => this.handleMessage(message));
      this.presentationReads.add(reading);
      void reading.then(
        () => this.presentationReads.delete(reading),
        (error: unknown) => {
          this.presentationReads.delete(reading);
          this.fail(error instanceof Error ? error : new Error(String(error)));
        },
      );
      return;
    }
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    this.lastQueuedMessageStarted = started;
    this.processing = this.processing
      .then(async () => {
        const handling = this.handleMessage(message);
        markStarted();
        await handling;
      })
      .catch((error: unknown) => {
        markStarted();
        this.fail(error instanceof Error ? error : new Error(String(error)));
      });
  }

  private decodeLine(line: string): ZCodeProtocolMessage | null {
    let decoded: unknown;
    try {
      decoded = JSON.parse(line);
    } catch (error) {
      this.options.logger?.warn("ZCode Protocol JSON parse failed", {
        error: error instanceof Error ? error.message : String(error),
        event: "zcode_protocol.parse.failed",
        module: "bootstrap.zcode_protocol",
        status: "failed",
      });
      this.sendError("parse-error", -32700, "Parse error");
      return null;
    }

    const parsed = zcodeProtocolMessageSchema.safeParse(decoded);
    if (!parsed.success) {
      this.sendError("invalid-message", -32600, "Invalid ZCode Protocol message", {
        issues: parsed.error.issues,
      });
      return null;
    }

    return parsed.data;
  }

  private shouldBypassProcessingQueue(message: ZCodeProtocolMessage): boolean {
    // While a model task holds the serial queue, stop/cancel requests must still reach the server,
    // so the underlying AbortSignal reaches the real model request. The control face only bypasses the current execution; ordinary requests stay serial.
    return (
      "id" in message &&
      "method" in message &&
      (message.method === zcodeProtocolMethods.sessionStop ||
        message.method === zcodeProtocolMethods.workspaceCancelGenerateText ||
        MCP_APP_CONCURRENT_METHODS.has(message.method))
    );
  }

  private async handleMessage(message: ZCodeProtocolMessage): Promise<void> {
    if (this.terminal) return;
    const response = await this.options.handleMessage(message);
    if (response) {
      // Deterministic timing: take the current request outbox once, then write response
      // and notification consecutively. No queueMicrotask/setTimeout, and no relying on underlying packet ordering.
      const postResponseBatch =
        "id" in response && ("result" in response || "error" in response)
          ? (this.options.takePostResponseBatch?.(response.id) ?? {
              messages: this.options.takePostResponseMessages?.(response.id) ?? [],
              commit: () => true,
            })
          : { messages: [], commit: () => true };
      // An output EPIPE can happen while a subscribe handler is in flight. fail() already cleared
      // the outbox of that moment, but a late handler can still create a new request entry; here it is taken first for precise release,
      // and at terminal no response/initial is written anymore, avoiding reference leaks after close or writes onto a broken stream.
      if (this.terminal) return;
      this.send(response);
      for (const postResponseMessage of postResponseBatch.messages) {
        this.send(postResponseMessage);
      }
      // The old outbox already advanced the publisher watermark when logical frames were generated. Here
      // Writable.write() not throwing synchronously serves as the admission of "entered this connection-owned queue";
      // a later async EPIPE terminates the whole connection epoch, and an old subscription is not reused on a new pipe.
      if (!this.terminal) postResponseBatch.commit();
    }
  }

  private sendError(id: string, code: number, message: string, data?: unknown): void {
    this.send({
      error: {
        code,
        data,
        message,
      },
      id,
    });
  }
}
