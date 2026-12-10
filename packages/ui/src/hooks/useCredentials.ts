/**
 * useCredentials: credentials service hooks
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";

export function useCredentialStoreRecovery(enabled: boolean) {
  const { credentialService } = useServices();
  const [state, setState] = useState<
    | null
    | { status: "corrupt"; fingerprint: string }
    | { status: "recovered"; backupPath: string }
    | { status: "changed" }
  >(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const running = useRef<number | null>(null);
  useEffect(() => {
    const current = ++generation.current;
    running.current = null;
    setBusy(false);
    setFailed(false);
    setState(null);
    if (!enabled) {
      setState(null);
      return;
    }
    void credentialService
      .inspectStore()
      .then((result) => {
        if (generation.current === current && result?.status === "corrupt") setState(result);
      })
      .catch((error) => {
        // Permissions, the network and an old Host not supporting this capability are not container corruption, and no clear-all entry must be offered.
        if (generation.current === current)
          logger.warn("[credential-recovery] inspect failed", error);
      });
    return () => {
      generation.current += 1;
    };
  }, [credentialService, enabled]);
  const recover = useCallback(async () => {
    if (!enabled || state?.status !== "corrupt" || running.current !== null) return;
    const current = generation.current;
    running.current = current;
    setBusy(true);
    setFailed(false);
    try {
      const result = await credentialService.recoverStore(state.fingerprint);
      if (generation.current === current) setState(result);
    } catch (error) {
      if (generation.current === current) {
        logger.error("[credential-recovery] recovery failed", error);
        setFailed(true);
      }
    } finally {
      if (running.current === current) running.current = null;
      if (generation.current === current) setBusy(false);
    }
  }, [credentialService, enabled, state]);
  return { state, busy, failed, recover };
}

/** Base hook for credential management */
export function useCredentials() {
  const { credentialService } = useServices();

  const load = useCallback((key: string) => credentialService.load(key), [credentialService]);
  const save = useCallback(
    (key: string, value: string) => credentialService.save(key, value),
    [credentialService],
  );
  const del = useCallback((key: string) => credentialService.delete(key), [credentialService]);

  return { load, save, delete: del };
}

/** Convenience hook dedicated to the active provider access_token */
export function useAuthToken() {
  const { credentialService, oauthService } = useServices();

  const getToken = useCallback(async () => {
    const activeProvider = await oauthService.getActiveProvider();
    if (!activeProvider) {
      return null;
    }

    const namespacedToken = await credentialService.load(`oauth:${activeProvider}:access_token`);
    if (namespacedToken) {
      return namespacedToken;
    }

    // Old accounts from before the multi-provider upgrade wrote only auth_token.
    // A fallback read only for bigmodel is added here, so token reads do not briefly fail after the upgrade.
    if (activeProvider === "bigmodel") {
      return credentialService.load("auth_token");
    }

    return null;
  }, [credentialService, oauthService]);
  const setToken = useCallback(
    async (token: string) => {
      const activeProvider = await oauthService.getActiveProvider();
      if (!activeProvider) {
        throw new Error("There is no active provider, so the auth token cannot be written");
      }
      await credentialService.save(`oauth:${activeProvider}:access_token`, token);
    },
    [credentialService, oauthService],
  );
  const clearToken = useCallback(async () => {
    const activeProvider = await oauthService.getActiveProvider();
    if (!activeProvider) {
      return;
    }
    await credentialService.delete(`oauth:${activeProvider}:access_token`);
    if (activeProvider === "bigmodel") {
      await credentialService.delete("auth_token");
    }
  }, [credentialService, oauthService]);

  return { getToken, setToken, clearToken };
}
