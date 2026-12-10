// The selection "Comment" entry is open only to CLIs that declare conversationQuoteComment: an old CLI would silently strip the
// comment / agent on the reference, so the user would see the comment while the model would not receive it. A query failure, an old Host or a remote that has not implemented it is always hidden as unsupported.
import { useEffect, useState } from "react";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";

export function useSelectionCommentSupport(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  enabled: boolean,
): boolean {
  const { sparkAgentService } = useServices();
  const key = `${workspaceIdentity?.trim() ?? ""}\0${workspacePath}`;
  const [state, setState] = useState<{ key: string; supported: boolean } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    const query = sparkAgentService.supportsConversationQuoteComment;
    if (typeof query !== "function") return;
    query
      .call(sparkAgentService, {
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      })
      .then(
        (supported) => {
          if (!disposed) setState({ key, supported: supported === true });
        },
        (error: unknown) => {
          logger.warn("[selection-comment] Failed to read the comment capability, hiding the comment entry", { error });
          if (!disposed) setState({ key, supported: false });
        },
      );
    return () => {
      disposed = true;
    };
  }, [enabled, key, workspaceIdentity, workspacePath, sparkAgentService]);
  return enabled && state?.key === key && state.supported;
}
