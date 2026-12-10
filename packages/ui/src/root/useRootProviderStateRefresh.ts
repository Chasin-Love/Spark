import { useCallback } from "react";
import type { IServiceAccessor } from "@spark/services";
import { logger } from "@/logger.js";

type RootProviderStateServices = Pick<
  IServiceAccessor,
  "providerSettingsService"
>;

export async function refreshRootProviderState(
  services: RootProviderStateServices,
): Promise<void> {
  try {
    // Provider Runtime uniformly refreshes Config, Account Source and Registry; Root no longer maintains an old snapshot.
    await services.providerSettingsService.refresh(
      "root-provider-state-refresh",
    );
  } catch (error) {
    logger.error("[Root] Failed to refresh the Provider Runtime:", error);
  }
}

export function useRootProviderStateRefresh(services: IServiceAccessor) {
  return useCallback(
    () => refreshRootProviderState(services),
    [services.providerSettingsService],
  );
}
