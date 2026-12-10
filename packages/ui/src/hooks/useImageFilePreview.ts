import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOptionalServices } from "@/hooks/useServices.js";
import { isImagePreviewPath } from "@/lib/codeViewer.js";
import { parseMarkdownFileLinkTarget, resolveMarkdownFileLink } from "@/lib/markdownFileLink.js";
import { isAbsoluteFilePath } from "@/lib/path.js";
import { logger } from "@/logger.js";

export interface ImageFilePreviewContext {
  workspacePath: string;
  workspaceHomePath?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
}

type PreviewState = { key: string; loading: boolean; error: boolean; src?: string };

/** Reads the original target from the current workspace's Host, never guessing a path from the display file name or calling local file APIs. */
export function useImageFilePreview(href: string, context?: ImageFilePreviewContext) {
  const services = useOptionalServices();
  const path = useMemo(() => {
    if (!context) return undefined;
    // An explicit href with no directory segment is also a workspace-relative target; only ./ is added to the target, never switching to the display label.
    const targetHref = !/[\\/:#]/.test(href) ? `./${href}` : href;
    // A raw mention does not go through rehype: /data/a.png is an absolute path, and the
    // heuristic of the Markdown renderer that treats /a.png as a workspace-root-relative link must not be applied, otherwise the wrong file would be read.
    const parsed = parseMarkdownFileLinkTarget(href);
    const target = isAbsoluteFilePath(parsed.path)
      ? parsed
      : resolveMarkdownFileLink(context.workspacePath, targetHref, {
          homePath: context.workspaceHomePath,
        });
    return target && isImagePreviewPath(target.path) ? target.path : undefined;
  }, [href, context?.workspacePath, context?.workspaceHomePath]);
  const workspaceKey = context?.workspaceIdentity?.trim() || context?.workspacePath || "";
  const key = JSON.stringify([workspaceKey, context?.workspaceRemoteSessionId ?? "", path]);
  const sequence = useRef(0);
  const pending = useRef(false);
  const [state, setState] = useState<PreviewState | null>(null);
  useEffect(() => {
    sequence.current += 1;
    pending.current = false;
    setState(null);
    return () => {
      sequence.current += 1;
      pending.current = false;
    };
  }, [key, services]);
  const open = useCallback(async () => {
    if (!path || !services || pending.current) return;
    const request = ++sequence.current;
    pending.current = true;
    setState({ key, loading: true, error: false });
    try {
      // ServiceProvider has already bound the Host per local/remote workspace; the same path does not mean the same workspace.
      const result = await services.fileService.readMediaPreview({ path });
      if (request !== sequence.current) return;
      if (!result.mediaType.startsWith("image/")) throw new Error("Not an image preview");
      setState({
        key,
        loading: false,
        error: false,
        src: `data:${result.mediaType};base64,${result.dataBase64}`,
      });
    } catch (error) {
      if (request !== sequence.current) return;
      logger.warn("[ImageFileMention] Image file reference preview failed", {
        path,
        workspaceKey,
        error: error instanceof Error ? error.message : String(error),
      });
      setState({ key, loading: false, error: true });
    } finally {
      if (request === sequence.current) pending.current = false;
    }
  }, [key, path, services, workspaceKey]);
  const close = useCallback(() => {
    sequence.current += 1;
    pending.current = false;
    setState(null);
  }, []);
  return {
    available: Boolean(path && services),
    state: state?.key === key ? state : null,
    open,
    close,
  };
}
