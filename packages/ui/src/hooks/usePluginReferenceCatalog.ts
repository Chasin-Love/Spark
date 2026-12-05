import { useEffect, useMemo, useRef, useState } from "react";
import type {
  SparkPluginReferenceCatalogEntry,
  SparkPluginsReferenceCatalogResult,
} from "@spark/shared";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { logger } from "@/logger.js";

export interface PluginReferenceCatalogState {
  entries: SparkPluginReferenceCatalogEntry[];
  authority: "session" | "workspace" | null;
  loading: boolean;
  error: string | null;
}

const EMPTY_STATE: PluginReferenceCatalogState = {
  entries: [],
  authority: null,
  loading: false,
  error: null,
};

interface ScopedPluginReferenceCatalogState {
  scope: object | null;
  value: PluginReferenceCatalogState;
}

const EMPTY_SCOPED_STATE: ScopedPluginReferenceCatalogState = {
  scope: null,
  value: EMPTY_STATE,
};

export interface PluginReferenceCatalogOptions {
  preferredRemoteSessionId?: string;
  /** Explicit retry generation; the menu re-queries when reopened, and closing the menu does not clear the catalog already loaded. */
  refreshRevision?: number;
  /** Merges only unfinished requests of the same Session within the current runtime; released immediately after settle. */
  dedupeSessionRequest?: boolean;
  suppressErrorLog?: boolean;
}

let sessionCatalogRequests = new WeakMap<
  object,
  Map<string, Promise<SparkPluginsReferenceCatalogResult>>
>();

export function clearPluginReferenceCatalogCacheForTest(): void {
  sessionCatalogRequests = new WeakMap();
}

function releaseSessionCatalogRequest(
  services: object,
  serviceCache: Map<string, Promise<SparkPluginsReferenceCatalogResult>>,
  requestKey: string,
  request: Promise<SparkPluginsReferenceCatalogResult>,
): void {
  // A successful Promise used to stay resident forever and, after the Agent runtime changed generation, kept posing as the new
  // runtime's Session authority. The cache can only do in-flight single-flight during mounting; when an old request
  // settles/unmounts it must not delete by mistake a new request that has replaced it under the same key.
  if (serviceCache.get(requestKey) !== request) return;
  serviceCache.delete(requestKey);
  if (serviceCache.size === 0) {
    sessionCatalogRequests.delete(services);
  }
}

function releaseSessionCatalogRequestWhenSettled(
  services: object,
  serviceCache: Map<string, Promise<SparkPluginsReferenceCatalogResult>>,
  requestKey: string,
  request: Promise<SparkPluginsReferenceCatalogResult>,
): void {
  const release = () => releaseSessionCatalogRequest(services, serviceCache, requestKey, request);
  void request.then(release, release);
}

/**
 * Plugin conversation reference catalog.
 * The authority is decided by sessionId: null (a new draft) → the workspace's current catalog;
 * non-null (an existing Session) → the session-owned catalog frozen when that Session was created.
 * Async results are checked against `workspaceKey + sessionId + runtime restart generation + request sequence number`: after the key changes or a new request is sent,
 * returns from an old workspace/session/process generation are all discarded and must not be filled back into the new target.
 */
export function usePluginReferenceCatalog(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  sessionId: string | null,
  enabled: boolean,
  options?: PluginReferenceCatalogOptions,
): PluginReferenceCatalogState {
  const resolution = useWorkspaceServicesResolution(
    workspacePath,
    options?.preferredRemoteSessionId,
    workspaceIdentity,
  );
  const [scopedState, setScopedState] =
    useState<ScopedPluginReferenceCatalogState>(EMPTY_SCOPED_STATE);
  const [runtimeRevision, setRuntimeRevision] = useState(0);
  const requestSeqRef = useRef(0);
  // Identity/isolation semantics are unified as workspaceKey = workspaceIdentity?.trim() || workspacePath.
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const remoteSessionId =
    resolution.remoteSessionId ?? options?.preferredRemoteSessionId ?? undefined;
  // The remote attachment is also an authority boundary. When the same workspace/session switches its remote runtime,
  // the catalog Promise frozen by the old process must not be reused.
  const requestKey = `${workspaceKey}|${remoteSessionId ?? "local"}|${sessionId ?? "draft"}|runtime:${runtimeRevision}|refresh:${options?.refreshRevision ?? 0}`;
  const services = resolution.services;
  const rpcReady = resolution.rpcReady;

  useEffect(() => {
    if (!enabled || !workspacePath || !sessionId || !rpcReady) return;
    const subscription = services.sparkAgentService.onAgentRuntimeRestarted((event) => {
      if (event.workspaceKey !== workspaceKey) return;
      // After a runtime restart, the workspace/session/attachment may all stay the same; advance the generation explicitly,
      // so the old authority is invalidated on the first frame and the new runtime must run the RPC again.
      setRuntimeRevision((current) => current + 1);
    });
    return () => subscription.dispose();
  }, [enabled, rpcReady, services, sessionId, workspaceKey, workspacePath]);
  // A new request identity is created every time the Picker reopens, the workspace/session/remote attachment changes, or the services
  // instance reconnects. Rendering accepts only results of the same scope, so the first frame in which the effect has not yet
  // sent the new request also does not briefly leak the previous authority's catalog.
  const requestScope = useMemo(
    () => ({}),
    [enabled, remoteSessionId, requestKey, rpcReady, services, workspacePath],
  );

  useEffect(() => {
    if (!enabled || !workspacePath || !rpcReady) {
      return;
    }
    const seq = ++requestSeqRef.current;
    let cancelled = false;
    setScopedState({
      scope: requestScope,
      value: { entries: [], authority: null, loading: true, error: null },
    });
    const params = {
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      ...(remoteSessionId ? { remoteSessionId } : {}),
      ...(sessionId ? { sessionId } : {}),
    };
    let request: Promise<SparkPluginsReferenceCatalogResult>;
    let requestServiceCache: Map<string, Promise<SparkPluginsReferenceCatalogResult>> | undefined;
    if (options?.dedupeSessionRequest && sessionId) {
      let serviceCache = sessionCatalogRequests.get(services);
      if (!serviceCache) {
        serviceCache = new Map();
        sessionCatalogRequests.set(services, serviceCache);
      }
      const cached = serviceCache.get(requestKey);
      request = cached ?? services.pluginManagementService.getPluginReferenceCatalog(params);
      requestServiceCache = serviceCache;
      if (!cached) {
        serviceCache.set(requestKey, request);
        releaseSessionCatalogRequestWhenSettled(services, serviceCache, requestKey, request);
      }
    } else {
      request = services.pluginManagementService.getPluginReferenceCatalog(params);
    }
    request
      .then((result) => {
        if (cancelled || seq !== requestSeqRef.current) return;
        setScopedState({
          scope: requestScope,
          value: {
            entries: result.plugins,
            authority: result.authority,
            loading: false,
            error: null,
          },
        });
      })
      .catch((error: unknown) => {
        if (cancelled || seq !== requestSeqRef.current) return;
        const message = error instanceof Error ? error.message : String(error);
        // fail closed: when the query fails the Picker shows an error state and does not fall back to the data of another authority.
        if (!options?.suppressErrorLog) {
          logger.warn("[usePluginReferenceCatalog] Failed to fetch the Plugin reference catalog", {
            error: message,
            requestKey,
          });
        }
        setScopedState({
          scope: requestScope,
          value: {
            entries: [],
            authority: null,
            loading: false,
            error: message,
          },
        });
      });
    return () => {
      cancelled = true;
      if (requestServiceCache) {
        releaseSessionCatalogRequest(services, requestServiceCache, requestKey, request);
      }
    };
    // requestKey already covers combined changes of workspaceKey and sessionId.
  }, [
    enabled,
    options?.dedupeSessionRequest,
    options?.suppressErrorLog,
    remoteSessionId,
    requestKey,
    requestScope,
    rpcReady,
    services,
    sessionId,
    workspaceIdentity,
    workspacePath,
  ]);

  if (!enabled || !workspacePath || !rpcReady || scopedState.scope !== requestScope) {
    return EMPTY_STATE;
  }
  return scopedState.value;
}
