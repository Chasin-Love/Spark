import type { TraceContext } from "../tracing/tracer.js";

/** Only for topic attachments the current task has already received; identity resolves from trusted input, never model-specified. */
export interface TopicResourcePort {
  /** The explicit send capability of the same trusted Host channel; by default the CLI may not seek other bot credentials on its own. */
  reply?(
    request: import("@spark/shared").ChannelReplyRequest,
    context: { signal: AbortSignal; trace?: TraceContext },
  ): Promise<import("@spark/shared").ChannelReplyResult>;
  read(
    request: {
      taskId: string;
      inputId: string;
      authorizationId: string;
      messageId: string;
      resourceIndex: number;
    },
    context: { signal: AbortSignal; trace?: TraceContext },
  ): Promise<{ ref: string; fileName: string; mime: string; bytes: number }>;
}
