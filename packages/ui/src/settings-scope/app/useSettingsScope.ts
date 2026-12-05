import { useCallback, useEffect, useMemo, useState } from "react";
import type { IServiceAccessor } from "@spark/services";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useRemoteDevicePresentationInputs } from "@/hooks/useSourceServerStatuses.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { getWorkspaceSourceServerId } from "@/conversation-workspace-target/sourceIdentity.js";
import {
  formatRemoteDeviceName,
  resolveRemoteConnectionPresentation,
} from "@/lib/remoteConnectionPresentation.js";
import { getPathLeaf } from "@/lib/path.js";
import { logger } from "@/logger.js";
import type {
  SettingsScopeDevice,
  SettingsScopeDeviceState,
  SettingsScopeState,
  SettingsUserScope,
} from "@/settings-scope/contract.js";
import {
  LOCAL_USER_SCOPE_KEY,
  buildSettingsScopeGroups,
  isUserScopeKey,
  remoteUserScopeKey,
  resolveDefaultSettingsScopeKey,
  resolveSettingsScope,
} from "@/settings-scope/domain/scope.js";
import {
  ensureSourceSettingsServices,
  useSourceSettingsServices,
} from "@/store/sourceSettingsServiceStore.js";
import {
  useConfigWorkspaceTargets,
  type ConfigWorkspaceTarget,
} from "@/workspace-config-catalog/index.js";

function useServicesHomeDir(services: IServiceAccessor | undefined): string | undefined {
  const [snapshot, setSnapshot] = useState<{
    services: IServiceAccessor;
    homedir: string;
  } | null>(null);
  useEffect(() => {
    const info = services?.systemService?.info;
    if (!services || !info) return;
    let current = true;
    // A late result belongs only to the set of services that initiated the request: after switching devices or an attachment generation change, the old result is discarded.
    void info.call(services.systemService).then(
      (result) => {
        if (current) setSnapshot({ services, homedir: result.homedir });
      },
      (error: unknown) => {
        if (current) logger.warn("[settings-scope] Failed to read the device home folder", error);
      },
    );
    return () => {
      current = false;
    };
  }, [services]);
  return snapshot && snapshot.services === services ? snapshot.homedir : undefined;
}

/**
 * The remote "User" is read and written only through that device's source-settings attachment, and does not require opening a project.
 * When the device is offline the Host detaches the attachment, but the renderer can only sense it through the port close;
 * so the online judgment follows the management snapshot, and when offline the old services are no longer used even if they are still in the registry (fail-closed).
 */
function useRemoteUserServices(sourceServerId: string | null, online: boolean) {
  const request = useOptionalPlatform()?.requestSourceSettingsAttachment;
  const registered = useSourceSettingsServices(sourceServerId ?? undefined);
  const services = sourceServerId && online ? registered : undefined;
  const [failedSourceServerId, setFailedSourceServerId] = useState<string | null>(null);
  useEffect(() => {
    if (!sourceServerId || !online || registered || !request) return;
    let current = true;
    setFailedSourceServerId(null);
    ensureSourceSettingsServices(sourceServerId, request).catch((error: unknown) => {
      logger.warn("[settings-scope] Failed to request the device config connection", {
        sourceServerId,
        error: error instanceof Error ? error.message : String(error),
      });
      if (current) setFailedSourceServerId(sourceServerId);
    });
    return () => {
      current = false;
    };
  }, [online, registered, request, sourceServerId]);
  const homedir = useServicesHomeDir(services);
  return {
    services,
    homedir,
    failed: Boolean(sourceServerId && failedSourceServerId === sourceServerId && !registered),
  };
}

function normalizeInitialScopeKey(key: string | undefined): string | null {
  const trimmed = key?.trim();
  // The "user" returned by the plugin store means "the user view of the current device", resolved by the default rules to the device where the current workspace is.
  return trimmed && trimmed !== LOCAL_USER_SCOPE_KEY ? trimmed : null;
}

/**
 * The single state owner of the settings page Scope (shared by plugins / MCP / skills / commands / subagents / hooks).
 *
 * ```text
 * config directory table (projects) ──┐
 * management snapshot (device name/online) ──┼─▶ groups ─▶ menu
 * platform capability (attachment) ──┘
 * selectedScopeKey ─▶ resolveSettingsScope ─▶ ready / offline(fail-closed) / missing(fall back to the same device's "User")
 *                                         └▶ user: local base services | remote source-settings + home
 * ```
 */
export function useSettingsScope(params: {
  workspacePath?: string | null;
  workspaceIdentity?: string | null;
  initialScopeKey?: string;
  /** Notification when the selected project has been closed and it falls back to the same device's "User" (the plugin page keeps its existing prompt). */
  onFallback?(): void;
}): SettingsScopeState {
  const { workspacePath, workspaceIdentity, initialScopeKey, onFallback } = params;
  const base = useBaseWorkspaceServices();
  const remoteUserAvailable = Boolean(useOptionalPlatform()?.requestSourceSettingsAttachment);
  const { targets, loaded: catalogLoaded } = useConfigWorkspaceTargets();
  const inputs = useRemoteDevicePresentationInputs();
  const devices = useMemo<SettingsScopeDeviceState[]>(
    () =>
      [...inputs.entries()].map(([sourceServerId, input]) => ({
        sourceServerId,
        name: formatRemoteDeviceName(input.target, input.displayName) ?? sourceServerId,
        // Consistent with the "Connected" judgment of the device row on the data sync page: taken only from the management snapshot.
        online: resolveRemoteConnectionPresentation(input).status === "online",
      })),
    [inputs],
  );
  const context = useMemo(
    () => ({ targets, devices, remoteUserAvailable }),
    [devices, remoteUserAvailable, targets],
  );
  const groups = useMemo(() => buildSettingsScopeGroups(context), [context]);
  const activeTarget = workspaceIdentity?.trim()
    ? targets.find((target) => target.workspaceIdentity === workspaceIdentity)
    : undefined;
  const defaultKey = resolveDefaultSettingsScopeKey({
    workspacePath,
    workspaceIdentity,
    remoteTarget: activeTarget?.remoteTarget,
    remoteUserAvailable,
  });
  const [pickedKey, setPickedKey] = useState(() => normalizeInitialScopeKey(initialScopeKey));
  useEffect(() => setPickedKey(normalizeInitialScopeKey(initialScopeKey)), [initialScopeKey]);
  const selectedScopeKey = pickedKey ?? defaultKey;
  const rawResolution = resolveSettingsScope(selectedScopeKey, context);
  // The project the default key points to may not yet appear in the directory table (async read): resolve by the fallback target only in this frame, without rewriting the selection.
  const resolution =
    rawResolution.status === "missing" && pickedKey === null
      ? resolveSettingsScope(rawResolution.fallbackKey, context)
      : rawResolution;
  const fallbackKey =
    // The empty directory at the initial mount does not mean the project was deleted, and it must not drop the review entry's workspace ahead of the async read.
    catalogLoaded && rawResolution.status === "missing" && pickedKey !== null
      ? rawResolution.fallbackKey
      : null;
  useEffect(() => {
    if (fallbackKey === null) return;
    // The project the user selected has been closed or disconnected: explicitly fall back to the "User" of the same device and prompt, without silently rewriting to another device.
    setPickedKey(fallbackKey);
    onFallback?.();
  }, [fallbackKey, onFallback]);

  const device: SettingsScopeDevice =
    resolution.status === "missing" ? { kind: "local" } : resolution.device;
  const deviceId = device.kind === "local" ? "local" : device.id;
  const deviceTargets = useMemo(
    () =>
      groups
        .find((group) => (group.device.kind === "local" ? "local" : group.device.id) === deviceId)
        ?.options.flatMap((option) => (option.target ? [option.target] : [])) ?? [],
    [deviceId, groups],
  );

  const remoteSourceServerId =
    device.kind === "remote" && remoteUserAvailable ? device.sourceServerId : null;
  const remoteOnline = remoteSourceServerId
    ? devices.some((item) => item.sourceServerId === remoteSourceServerId && item.online)
    : false;
  const remote = useRemoteUserServices(remoteSourceServerId, remoteOnline);
  const localHomeDir = useServicesHomeDir(base);
  const localAnchor = useMemo<ConfigWorkspaceTarget | null>(() => {
    if (device.kind !== "local") return null;
    // The local "User" borrows a local project as the cwd that the plugin / skill interface needs (consistent with the old behavior); when there is no local project the local home is used.
    const activeLocal =
      workspacePath && !workspaceIdentity?.trim()
        ? (deviceTargets.find((target) => target.workspacePath === workspacePath) ?? {
            workspacePath,
            label: getPathLeaf(workspacePath) || workspacePath,
          })
        : undefined;
    const anchor = activeLocal ?? deviceTargets[0];
    if (anchor) return anchor;
    return localHomeDir ? { workspacePath: localHomeDir, label: localHomeDir } : null;
  }, [device.kind, deviceTargets, localHomeDir, workspaceIdentity, workspacePath]);

  const user: SettingsUserScope =
    device.kind === "local"
      ? localAnchor
        ? { status: "ready", target: localAnchor, unscopedServices: base }
        : { status: "connecting" }
      : !remoteSourceServerId
        ? { status: "unavailable" }
        : !remoteOnline || remote.failed
          ? { status: "offline" }
          : remote.services && remote.homedir
            ? {
                status: "ready",
                target: { workspacePath: remote.homedir, label: remote.homedir },
                unscopedServices: remote.services,
                cacheAuthorityKey: `source-settings:${remoteSourceServerId}`,
              }
            : { status: "connecting" };

  const syncSourceServerId =
    resolution.status === "ready" && resolution.kind === "user" && device.kind === "remote"
      ? device.sourceServerId
      : null;
  const activeDeviceId = workspaceIdentity?.trim()
    ? workspacePath
      ? (getWorkspaceSourceServerId({
          workspacePath,
          workspaceIdentity: workspaceIdentity.trim(),
          remoteTarget: activeTarget?.remoteTarget,
        }) ??
        activeTarget?.hostId ??
        null)
      : null
    : "local";
  const deviceUserKey =
    device.kind === "local"
      ? LOCAL_USER_SCOPE_KEY
      : device.sourceServerId
        ? remoteUserScopeKey(device.sourceServerId)
        : LOCAL_USER_SCOPE_KEY;
  const setSelectedScopeKey = useCallback((key: string) => setPickedKey(key), []);
  const toLocalScopeKey = useCallback(
    (pageKey: string) => (isUserScopeKey(pageKey) ? LOCAL_USER_SCOPE_KEY : pageKey),
    [],
  );
  const toPageScopeKey = useCallback(
    (localKey: string) => (localKey === LOCAL_USER_SCOPE_KEY ? deviceUserKey : localKey),
    [deviceUserKey],
  );
  return {
    groups,
    selectedScopeKey: resolution.status === "missing" ? selectedScopeKey : resolution.key,
    setSelectedScopeKey,
    resolution,
    device,
    deviceTargets,
    user,
    syncSourceServerId,
    isActiveWorkspaceDevice: activeDeviceId === deviceId,
    toLocalScopeKey,
    toPageScopeKey,
  };
}
