import {
  sparkTopicResourceReadParamsSchema,
  sparkTopicResourceReadResultSchema,
  type SparkTopicResourceReadParams,
  type SparkTopicResourceReadResult,
  type SparkPromptAttachment,
  type ZCodeProtocolTrace,
} from "@spark/shared";

const RESOURCE_TIMEOUT_MS = 120_000;
export interface TopicResourceBridgeDependencies {
  validate(
    request: SparkTopicResourceReadParams,
    signal: AbortSignal,
    trace?: ZCodeProtocolTrace,
  ): Promise<void>;
  read(
    request: SparkTopicResourceReadParams,
    signal: AbortSignal,
    trace?: ZCodeProtocolTrace,
  ): Promise<SparkPromptAttachment>;
  upload(
    request: SparkTopicResourceReadParams,
    attachment: SparkPromptAttachment,
    signal: AbortSignal,
    trace?: ZCodeProtocolTrace,
  ): Promise<SparkTopicResourceReadResult>;
}

/** Every actual CLI connection owns an independent cancel domain, and must not cancel a read of another workspace or another task. */
export function createTopicResourceBridge(
  dependencies: TopicResourceBridgeDependencies | (() => TopicResourceBridgeDependencies),
) {
  const pending = new Map<string, { taskId: string; controller: AbortController }>();
  let disposed = false;
  return {
    async read(value: unknown, trace?: ZCodeProtocolTrace): Promise<SparkTopicResourceReadResult> {
      const request = sparkTopicResourceReadParamsSchema.parse(value);
      if (disposed) throw new Error("Topic resource connection is closed");
      if (pending.has(request.requestId))
        throw new Error("Topic resource request is already active");
      const controller = new AbortController();
      pending.set(request.requestId, { taskId: request.taskId, controller });
      const timer = setTimeout(
        () => controller.abort(new Error("Topic resource request timed out")),
        RESOURCE_TIMEOUT_MS,
      );
      try {
        // Pin this request's route; during an async download it must not be redirected to another logical session by later workspace access.
        const deps = typeof dependencies === "function" ? dependencies() : dependencies;
        const attachment = await deps.read(request, controller.signal, trace);
        controller.signal.throwIfAborted();
        const result = await deps.upload(request, attachment, controller.signal, trace);
        controller.signal.throwIfAborted();
        // The group may be disabled during chunked transfer; re-check authorization before returning the reference, and do not expose the file path of an invalidated request.
        await deps.validate(request, controller.signal, trace);
        // The authorization check also contains async IO; a request canceled during the check must not return an attachment reference anymore.
        controller.signal.throwIfAborted();
        return sparkTopicResourceReadResultSchema.parse(result);
      } finally {
        clearTimeout(timer);
        pending.delete(request.requestId);
      }
    },
    cancel(request: { requestId: string; taskId: string }): boolean {
      const operation = pending.get(request.requestId);
      if (!operation || operation.taskId !== request.taskId) return false;
      operation.controller.abort(new Error("Topic resource request cancelled"));
      return true;
    },
    dispose() {
      disposed = true;
      for (const operation of pending.values())
        operation.controller.abort(new Error("Topic resource connection closed"));
      pending.clear();
    },
  };
}
