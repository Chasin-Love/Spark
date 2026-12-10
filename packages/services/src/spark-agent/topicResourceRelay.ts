import { createHash } from "node:crypto";
import {
  TOPIC_RESOURCE_RELAY_CHUNK_BYTES,
  sparkTopicResourceRelayRequestSchema,
  sparkTopicResourceRelayKeySchema,
  sparkTopicResourceRelayChunkRequestSchema,
  sparkTopicResourceRelayMetadataSchema,
  type SparkTopicResourceRelayRequest,
  type SparkPromptAttachment,
} from "@spark/shared";
import { PROTOCOL_V4_LIMITS } from "@spark/shared/forge-protocol-v4";

export interface TopicResourceRelayDependencies {
  reply?(
    request: import("@spark/shared").ChannelReplyHostRequest,
  ): Promise<import("@spark/shared").ChannelReplyResult>;
  validate(request: SparkTopicResourceRelayRequest, signal: AbortSignal): Promise<void>;
  read(
    request: SparkTopicResourceRelayRequest,
    signal: AbortSignal,
  ): Promise<SparkPromptAttachment>;
}
interface Transfer {
  request: SparkTopicResourceRelayRequest;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  data?: Buffer;
}

/** Caches only bounded attachment bytes; overload is rejected directly and does not form a second execution queue. Each remote connection holds its own. */
export function createTopicResourceRelay(deps: TopicResourceRelayDependencies) {
  const transfers = new Map<string, Transfer>();
  let disposed = false;
  const release = (id: string, expected?: Transfer) => {
    const entry = transfers.get(id);
    // After a cancel the same ID may start again; a late exception from an old read must not delete the new transfer.
    if (!entry || (expected && entry !== expected)) return;
    transfers.delete(id);
    clearTimeout(entry.timer);
    entry.controller.abort(new Error("Topic resource transfer closed"));
    entry.data = undefined;
  };
  const lookup = (value: unknown) => {
    const key = sparkTopicResourceRelayKeySchema.parse(value);
    const entry = transfers.get(key.requestId);
    if (disposed || !entry || entry.request.taskId !== key.taskId)
      throw new Error("Topic resource transfer unavailable");
    entry.controller.signal.throwIfAborted();
    return entry;
  };
  return {
    async begin(value: unknown) {
      const request = sparkTopicResourceRelayRequestSchema.parse(value);
      if (disposed) throw new Error("Topic resource connection closed");
      if (transfers.has(request.requestId))
        throw new Error("Topic resource request already active");
      if (transfers.size >= 2) throw new Error("Topic resource transfer busy");
      const controller = new AbortController();
      const entry: Transfer = {
        request,
        controller,
        timer: setTimeout(() => release(request.requestId), 120_000),
      };
      transfers.set(request.requestId, entry);
      try {
        await deps.validate(request, controller.signal);
        controller.signal.throwIfAborted();
        const attachment = await deps.read(request, controller.signal);
        controller.signal.throwIfAborted();
        const encoded = attachment.dataBase64;
        if (
          encoded === undefined ||
          encoded.length > Math.ceil(PROTOCOL_V4_LIMITS.attachmentMaxBytes / 3) * 4
        )
          throw new Error("Topic resource exceeds transfer limit");
        const data = Buffer.from(encoded, "base64");
        if (data.toString("base64") !== encoded) throw new Error("Invalid topic resource encoding");
        const metadata = sparkTopicResourceRelayMetadataSchema.parse({
          fileName: attachment.filename,
          mime: attachment.mimeType,
          bytes: data.length,
          totalChunks: Math.ceil(data.length / TOPIC_RESOURCE_RELAY_CHUNK_BYTES),
          checksum: `sha256:${createHash("sha256").update(data).digest("hex")}`,
        });
        await deps.validate(request, controller.signal);
        controller.signal.throwIfAborted();
        entry.data = data;
        return metadata;
      } catch (error) {
        release(request.requestId, entry);
        throw error;
      }
    },
    async chunk(value: unknown) {
      const { index, ...key } = sparkTopicResourceRelayChunkRequestSchema.parse(value);
      const entry = lookup(key);
      try {
        await deps.validate(entry.request, entry.controller.signal);
        entry.controller.signal.throwIfAborted();
        const data = entry.data;
        if (!data || index >= Math.ceil(data.length / TOPIC_RESOURCE_RELAY_CHUNK_BYTES))
          throw new Error("Topic resource chunk unavailable");
        return {
          dataBase64: data
            .subarray(
              index * TOPIC_RESOURCE_RELAY_CHUNK_BYTES,
              (index + 1) * TOPIC_RESOURCE_RELAY_CHUNK_BYTES,
            )
            .toString("base64"),
        };
      } catch (error) {
        release(key.requestId, entry);
        throw error;
      }
    },
    async finish(value: unknown) {
      const entry = lookup(value);
      try {
        if (!entry.data) throw new Error("Topic resource is not ready");
        await deps.validate(entry.request, entry.controller.signal);
        entry.controller.signal.throwIfAborted();
        return { completed: true as const };
      } finally {
        release(entry.request.requestId, entry);
      }
    },
    cancel(value: unknown) {
      const key = sparkTopicResourceRelayKeySchema.parse(value);
      if (transfers.get(key.requestId)?.request.taskId !== key.taskId) return false;
      release(key.requestId);
      return true;
    },
    dispose() {
      disposed = true;
      for (const key of transfers.keys()) release(key);
    },
  };
}
