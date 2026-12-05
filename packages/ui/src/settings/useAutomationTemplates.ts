import { useEffect, useMemo } from "react";
import { isValidCronExpr, type IClientScenesService } from "@spark/services";
import {
  isClientScenesBusinessError,
  useClientScenesResource,
} from "@/hooks/useClientScenesResource.js";
import { logger } from "@/logger.js";
import {
  mapClientScenesToAutomationTemplates,
  type AutomationTemplateCatalog,
} from "@/settings/automationTemplateCatalog.js";
import { buildBundledAutomationScenes } from "@/settings/bundledAutomationScenes.js";

export type AutomationTemplateCatalogState = AutomationTemplateCatalog & {
  loading: boolean;
};

export function useAutomationTemplates(
  clientScenesService: IClientScenesService,
): AutomationTemplateCatalogState {
  const { scenes, loading, error } = useClientScenesResource(clientScenesService);
  const catalog = useMemo(() => {
    const remoteCatalog = mapClientScenesToAutomationTemplates(scenes, isValidCronExpr);
    // The remote scenes API is optional; when it is unreachable or returns no scheduled templates,
    // fall back to the bundled local catalog so the scheduled-template area is never empty.
    if (remoteCatalog.scheduled.length > 0) return remoteCatalog;
    const bundledCatalog = mapClientScenesToAutomationTemplates(
      buildBundledAutomationScenes(),
      isValidCronExpr,
    );
    return { ...bundledCatalog, offPeak: remoteCatalog.offPeak };
  }, [scenes]);

  useEffect(() => {
    if (!error) return;
    if (isClientScenesBusinessError(error)) {
      logger.warn("[automation-templates] Client Scenes returned a failure, keeping the manual create entry", {
        code: error.code,
        message: error.responseMessage,
      });
      return;
    }
    logger.warn("[automation-templates] The Client Scenes request failed, keeping the manual create entry", {
      error: error.message,
    });
  }, [error]);

  useEffect(() => {
    if (catalog.rejectedScheduledTemplateIds.length === 0) return;
    logger.warn("[automation-templates] Rejected a scheduled template with an empty title or a schedule that cannot be edited safely", {
      templateIds: catalog.rejectedScheduledTemplateIds,
    });
  }, [catalog.rejectedScheduledTemplateIds]);

  return {
    ...catalog,
    loading,
  };
}
