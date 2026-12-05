import { channelReplyResultSchema } from "@spark/shared";
import { randomUUID } from "node:crypto";
import type { TopicResourcePort } from "@spark/contracts";
import {
  zcodeProtocolMethods,
  sparkTopicResourceReadResultSchema,
  sparkTopicResourceCancelResultSchema,
} from "@spark/shared";
import {
  protocolTraceFromTraceContext,
  type ZCodeProtocolAgentServerContext,
} from "./server-types.js";

const RESOURCE_TIMEOUT_MS = 120_000;

export function createProtocolTopicResourcePort(
  context: ZCodeProtocolAgentServerContext,
): TopicResourcePort {
  return {
    async reply(request, options) {
      options.signal.throwIfAborted();
      return context.requestClient(
        zcodeProtocolMethods.channelReply,
        request,
        channelReplyResultSchema,
        {
          signal: options.signal,
          trace: options.trace ? protocolTraceFromTraceContext(options.trace) : undefined,
          timeoutMs: 60_000,
        },
      );
    },
    async read(request, options) {
      options.signal.throwIfAborted();
      const requestId = randomUUID();
      // Reason: the Core trace carries extra fields like sessionId; sending it verbatim would fail the Host strict validation and disconnect the whole CLI.
      const trace = options.trace ? protocolTraceFromTraceContext(options.trace) : undefined;
      const cancel = async () => {
        try {
          await context.requestClient(
            zcodeProtocolMethods.topicResourceCancel,
            { requestId, taskId: request.taskId },
            sparkTopicResourceCancelResultSchema,
            { timeoutMs: RESOURCE_TIMEOUT_MS, trace },
          );
        } catch {
          // Reason: on disconnect requestClient throws synchronously; it must not bubble out of the abort listener and kill the CLI.
          // Cancellation is best-effort notification; the original read request keeps its cancel/disconnect error, with no reconnect or re-execution.
        }
      };
      options.signal.addEventListener("abort", cancel, { once: true });
      try {
        const result = await context.requestClient(
          zcodeProtocolMethods.topicResourceRead,
          { ...request, requestId },
          sparkTopicResourceReadResultSchema,
          { signal: options.signal, trace, timeoutMs: RESOURCE_TIMEOUT_MS },
        );
        options.signal.throwIfAborted();
        return result;
      } finally {
        options.signal.removeEventListener("abort", cancel);
      }
    },
  };
}
