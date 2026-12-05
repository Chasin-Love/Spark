import { useEffect, useMemo } from "react";
import type { IClientScenesService } from "@spark/services";
import {
  isClientScenesBusinessError,
  useClientScenesResource,
} from "@/hooks/useClientScenesResource.js";
import { logger } from "@/logger.js";
import {
  mapClientScenesToDraftSuggestedPromptItems,
  type DraftSuggestedPromptItem,
} from "@/v4/draftSuggestedPromptItems.js";

export function useDraftSuggestedPromptItems({
  clientScenesService,
  rpcReady,
  workspaceKey,
}: {
  clientScenesService: IClientScenesService;
  rpcReady: boolean;
  workspaceKey: string;
}): DraftSuggestedPromptItem[] {
  const clientScenes = useClientScenesResource(clientScenesService, {
    enabled: rpcReady,
  });

  useEffect(() => {
    const error = clientScenes.error;
    if (!error) return;
    if (isClientScenesBusinessError(error)) {
      logger.warn("[v4-suggested-prompts] Client scenes returned a failure, keeping the recommendation list empty", {
        code: error.code,
        message: error.responseMessage,
        workspaceKey,
      });
      return;
    }
    const vendorOff = error.message.includes("vendor endpoints are off");
    (vendorOff ? logger.info.bind(logger) : logger.warn.bind(logger))("[v4-suggested-prompts] " + (vendorOff ? "Client scenes skipped (vendor off), the recommendation list stays empty" : "The Client scenes request failed, keeping the recommendation list empty"), {
      error: error.message,
      workspaceKey,
    });
  }, [clientScenes.error, workspaceKey]);

  return useMemo(
    () => mapClientScenesToDraftSuggestedPromptItems(clientScenes.scenes),
    [clientScenes.scenes],
  );
}
