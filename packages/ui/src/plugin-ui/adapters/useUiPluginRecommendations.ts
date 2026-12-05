import { useEffect, useState } from "react";
import type { ClientConfigSnapshot } from "@spark/shared";
import { useOptionalServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";

/** Caching and request coalescing belong to the Host config service; here only the display projection of the current entry is held. */
export function useUiPluginRecommendations(enabled: boolean) {
  const service = useOptionalServices()?.clientConfigService;
  const [snapshot, setSnapshot] = useState<{
    service: typeof service;
    recommendations: ClientConfigSnapshot["uiPluginRecommendations"];
  }>();
  useEffect(() => {
    let active = true;
    setSnapshot(undefined);
    if (enabled && service) {
      void service.getSnapshot().then(
        ({ uiPluginRecommendations }) => {
          if (active) setSnapshot({ service, recommendations: uiPluginRecommendations ?? [] });
        },
        () => {
          if (active) {
            setSnapshot({ service, recommendations: [] });
            logger.warn("[plugin-ui] Failed to read the recommendation config");
          }
        },
      );
    }
    // After a service switch or the entry closing, an old request must not publish recommendations again.
    return () => {
      active = false;
    };
  }, [enabled, service]);
  const current = enabled && snapshot?.service === service ? snapshot : undefined;
  // An empty array cannot distinguish "not returned yet" from "confirmed no recommendations", to avoid flashing the empty state first on a cold start.
  return {
    recommendations: current?.recommendations ?? [],
    loading: enabled && Boolean(service) && !current,
  };
}
