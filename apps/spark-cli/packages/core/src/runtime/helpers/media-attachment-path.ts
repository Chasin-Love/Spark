import type {
  ModelInputMessage,
  ModelMessageContentBlock,
  ToolArtifactStorePort,
} from "../deps.js";

type PathProjectableMediaBlock =
  | Extract<ModelMessageContentBlock, { type: "image" | "video" }>
  | (Extract<ModelMessageContentBlock, { type: "file" }> & { mediaType: "application/pdf" });

export async function projectMessagesWithMediaAttachmentPaths(
  messages: ModelInputMessage[],
  artifactStore: ToolArtifactStorePort | undefined,
): Promise<ModelInputMessage[]> {
  let changed = false;
  const projected = await Promise.all(
    messages.map(async (message) => {
      if (message.role !== "user" || !Array.isArray(message.content)) return message;

      const mediaBlocks = message.content.filter(isPathProjectableUserMedia);
      if (mediaBlocks.length === 0) return message;
      const paths = await Promise.all(
        mediaBlocks.map((block) => resolveMediaAttachmentPath(block, artifactStore)),
      );
      const pathByBlock = new Map<PathProjectableMediaBlock, string>();
      mediaBlocks.forEach((block, index) => {
        const path = paths[index];
        if (path) pathByBlock.set(block, path);
      });
      if (pathByBlock.size === 0) return message;

      changed = true;
      const content = message.content.map((block) => {
        if (!isPathProjectableUserMedia(block) || !pathByBlock.has(block)) {
          return cloneContentBlock(block);
        }
        return {
          ...block,
          source: { ...block.source!, path: pathByBlock.get(block)! },
        };
      });
      content.push(
        ...[...pathByBlock.entries()].map(([block, path]) => ({
          type: "text" as const,
          text: mediaSourceText(block.type, path),
        })),
      );
      return {
        ...message,
        cacheControl: message.cacheControl ? { ...message.cacheControl } : undefined,
        content,
        toolCalls: message.toolCalls?.map((toolCall) => ({ ...toolCall })),
      };
    }),
  );
  return changed ? projected : messages;
}

function isPathProjectableUserMedia(
  block: ModelMessageContentBlock,
): block is PathProjectableMediaBlock {
  // inline only means provider-ready media; it does not guarantee a rebuildable durable artifact exists.
  // path is an optional enhancement; only an artifact URI or an existing local path takes part in materialization, so existing media sends are not blocked.
  return (
    (block.type === "image" || block.type === "video" || isPdfBlock(block)) &&
    ((block.source?.kind === "inline" &&
      (block.source?.uri?.startsWith("spark-artifact://") === true ||
        // LEGACY COMPAT: references written before the scheme rename use the old scheme.
        block.source?.uri?.startsWith("forge-artifact://") === true)) ||
      (block.source?.kind === "local_file" && Boolean(block.source.path)))
  );
}

async function resolveMediaAttachmentPath(
  block: PathProjectableMediaBlock,
  artifactStore: ToolArtifactStorePort | undefined,
): Promise<string | undefined> {
  const source = block.source!;
  const mediaType = isPdfBlock(block) ? "pdf" : block.type;
  if (source.kind === "local_file" && source.path) return source.path;

  const uri = source.uri;
  if (!(uri?.startsWith("spark-artifact://") || uri?.startsWith("forge-artifact://")) || !artifactStore?.ensureMediaAttachmentPath) {
    throw mediaAttachmentMaterializationError(mediaType, source.placeholder ?? uri ?? source.id);
  }
  try {
    // inline's derived path is not a session fact; even if an old path accidentally survives in the input,
    // it must be re-checked through the durable artifact URI, and the store rebuilds it when missing.
    const result = await artifactStore.ensureMediaAttachmentPath({
      mediaType: source.mimeType ?? block.mediaType,
      uri,
    });
    if (result.status === "unsupported") return undefined;
    if (!result.path.trim()) throw new Error("empty derived path");
    return result.path;
  } catch (error) {
    throw mediaAttachmentMaterializationError(mediaType, source.placeholder ?? uri, error);
  }
}

function mediaAttachmentMaterializationError(
  type: "image" | "video" | "pdf",
  label: string,
  cause?: unknown,
): Error {
  return new Error(`Unable to materialize ${type} attachment path: ${label}`, {
    cause: cause instanceof Error ? cause : undefined,
  });
}

function mediaSourceText(type: PathProjectableMediaBlock["type"], path: string): string {
  const label = type === "image" ? "Image" : type === "video" ? "Video" : "PDF";
  return `[${label}: source: ${path}]`;
}

function isPdfBlock(block: ModelMessageContentBlock): block is Extract<
  ModelMessageContentBlock,
  { type: "file" }
> & {
  mediaType: "application/pdf";
} {
  return (
    block.type === "file" &&
    block.mediaType.split(";", 1)[0]?.trim().toLowerCase() === "application/pdf"
  );
}

function cloneContentBlock(block: ModelMessageContentBlock): ModelMessageContentBlock {
  if (block.type === "image" || block.type === "video" || block.type === "file") {
    return { ...block, source: block.source ? { ...block.source } : undefined };
  }
  return { ...block };
}
