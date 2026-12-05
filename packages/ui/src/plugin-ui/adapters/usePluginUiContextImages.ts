import { useEffect, useRef, useState } from "react";
import type { PluginUiModelContext } from "../domain/pluginUiModelContext.js";
import { buildPluginUiImageFileName } from "../domain/pluginUiImageBlocks.js";

export interface ContextImageAttachmentsPort {
  addAttachmentFiles(files: File[]): string[];
  removeAttachment(id: string): void;
}

/**
 * The semantics of removing attachments differ by caller, and plugin context keeps its original behavior:
 * - removeStrategy "current": on removal uses the current removeAttachment (the original semantics of third-party plugin context: after switching session, removal happens on the new scope,
 *   the old session's attachments stay in the old scope, and are still there on switching back); "attached": uses the removeAttachment from the moment of attaching (web element chip:
 *   on switching session the screenshot in the old scope is removed too, and on switching back one is re-attached with the entry).
 */
export interface ContextImageAttachmentsOptions<T> {
  toFiles: (context: T) => File[];
  removeStrategy: "current" | "attached";
}

interface MaterializedContext<T> {
  context: T;
  ids: string[];
  /** The removeAttachment from the moment of attaching (used when removeStrategy is "attached") */
  remove: (id: string) => void;
}

/**
 * Materializes the images carried by a context entry into composer image attachments (the same pre-upload path as pasting a screenshot), shared by plugin context and the web element chip.
 * The attachment ids of each context are recorded here: when a new object with the same id (updateModelContext again / chip overwrite) comes or the entry is removed,
 * the old attachments are removed with it; after sending, attachments are cleaned up by the composer itself by frozen id, and the removal here is a no-op for already cleaned ids.
 * When attachments are full, addAttachmentFiles prompts by itself and returns [], and the entry carries only text as usual.
 */
export function useContextImageAttachments<T extends { id: string }>(
  contexts: readonly T[],
  port: ContextImageAttachmentsPort,
  options: ContextImageAttachmentsOptions<T>,
): ReadonlySet<string> {
  const materialized = useRef(new Map<string, MaterializedContext<T>>());
  /** The attachment ids managed here: the caller can use them to show things only on the entry (for example a web element reference does not repeat a thumbnail in the attachment row) */
  const [managedIds, setManagedIds] = useState<ReadonlySet<string>>(() => new Set());
  const portRef = useRef(port);
  portRef.current = port;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  useEffect(() => {
    const { toFiles, removeStrategy } = optionsRef.current;
    const release = (entry: MaterializedContext<T>) => {
      const remove =
        removeStrategy === "attached" ? entry.remove : portRef.current.removeAttachment;
      for (const id of entry.ids) {
        remove(id);
      }
    };
    const seen = new Set<string>();
    for (const context of contexts) {
      seen.add(context.id);
      const existing = materialized.current.get(context.id);
      if (existing?.context === context) continue;
      if (existing) {
        release(existing);
        materialized.current.delete(context.id);
      }
      const files = toFiles(context);
      if (files.length === 0) continue;
      materialized.current.set(context.id, {
        context,
        ids: portRef.current.addAttachmentFiles(files),
        remove: portRef.current.removeAttachment,
      });
    }
    for (const [id, entry] of materialized.current) {
      if (seen.has(id)) continue;
      release(entry);
      materialized.current.delete(id);
    }
    const ids = new Set([...materialized.current.values()].flatMap((entry) => entry.ids));
    setManagedIds((current) =>
      current.size === ids.size && [...ids].every((id) => current.has(id)) ? current : ids,
    );
  }, [contexts]);
  // Bugfix (!3450 CR-01): the mapping lives only in this ref. When the composer unmounts (closing a split pane, etc.) and remounts to the same session the mapping is empty,
  // and if the entry is still there another screenshot is added; deleting the entry afterwards removes only the new one, and the old screenshot stays in the attachments and goes out with the next turn.
  // An "attached" attachment is managed here, removed together and the mapping cleared on unmount, and re-attached per entry on remount, always one.
  // "current" (third-party plugin) keeps its original semantics unchanged.
  useEffect(() => {
    const entries = materialized.current;
    return () => {
      if (optionsRef.current.removeStrategy !== "attached") return;
      for (const entry of entries.values()) {
        for (const id of entry.ids) entry.remove(id);
      }
      entries.clear();
    };
  }, []);
  return managedIds;
}

function decodeBase64(dataBase64: string): ArrayBuffer {
  const binary = atob(dataBase64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return buffer;
}

function pluginUiContextImageFiles(context: PluginUiModelContext): File[] {
  return (context.images ?? []).map(
    (image, index) =>
      new File(
        [decodeBase64(image.dataBase64)],
        buildPluginUiImageFileName(context.pluginId, index, image.mimeType),
        { type: image.mimeType },
      ),
  );
}

const PLUGIN_UI_CONTEXT_IMAGE_OPTIONS: ContextImageAttachmentsOptions<PluginUiModelContext> = {
  toFiles: pluginUiContextImageFiles,
  // Third-party plugin context keeps the semantics from before the shared implementation was extracted: use the current removal function.
  removeStrategy: "current",
};

/** An image block in plugin context → an image attachment under this context's name, sent with the next turn. */
export function usePluginUiContextImages(
  contexts: readonly PluginUiModelContext[],
  port: ContextImageAttachmentsPort,
): void {
  useContextImageAttachments(contexts, port, PLUGIN_UI_CONTEXT_IMAGE_OPTIONS);
}
