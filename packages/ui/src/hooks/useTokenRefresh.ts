/**
 * useTokenRefresh: Token refresh hook (persistent layer)
 *
 * Mounted in the Root or App component, ensuring the 401 refresh works at any time.
 * Listens to the global 401 event and calls oauthService.refreshToken to refresh the token.
 */
import { useCallback } from "react";
import { logger } from "../logger.js";
import { useServices } from "./useServices.js";

export function useTokenRefresh() {
  const { oauthService } = useServices();

  /** Tries to refresh the token, returning false on failure */
  const tryRefresh = useCallback(async (): Promise<boolean> => {
    try {
      await oauthService.refreshToken();
      logger.info("[useTokenRefresh] Token refresh succeeded");
      return true;
    } catch (err) {
      logger.error("[useTokenRefresh] Token refresh failed:", err);
      return false;
    }
  }, [oauthService]);

  /** Clears all provider credentials */
  const clearCredentials = useCallback(async () => {
    await oauthService.logoutAll();
  }, [oauthService]);

  return { tryRefresh, clearCredentials };
}
