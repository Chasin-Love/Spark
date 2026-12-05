import { useCallback, type ReactNode } from "react";
import type { RemoteTarget } from "@spark/shared";
import { isDataSyncEntryRemoteTarget } from "@/data-sync/domain/entry.js";
import {
  useDataSyncDeviceOnline,
  useDataSyncEntry,
  type DataSyncEntryCategory,
} from "@/data-sync/ui/DataSyncEntry.js";

/**
 * The "remote context" of the skills, MCP, and plugins settings pages: when the current target is a connected SSH / WSL / Docker remote workspace,
 * the "Current remote workspace" hint is shown. For when the sync button shows, see `useSettingsDataSyncEntry`.
 */
export function shouldShowRemoteSyncActions(params: {
  remoteSessionId?: string | null;
  remoteTarget?: RemoteTarget | null;
  isWebRemoteControl?: boolean;
}): boolean {
  if (params.isWebRemoteControl) return false;
  return Boolean(
    params.remoteSessionId?.trim() && isDataSyncEntryRemoteTarget(params.remoteTarget),
  );
}

/** The target description in "Current remote workspace: {target}". */
export function formatRemoteSyncTargetLabel(
  remoteTarget: RemoteTarget,
  workspacePath: string,
): string {
  const target =
    remoteTarget.kind === "ssh"
      ? `${remoteTarget.username}@${remoteTarget.host}${remoteTarget.port ? `:${remoteTarget.port}` : ""}`
      : remoteTarget.kind === "wsl"
        ? ["WSL", remoteTarget.distro, remoteTarget.user?.trim()].filter(Boolean).join(" · ")
        : remoteTarget.kind === "docker"
          ? `Docker · ${remoteTarget.container}`
          : remoteTarget.kind;
  return workspacePath ? `${target} · ${workspacePath}` : target;
}

/**
 * The sync button on the skills, MCP, and plugins settings pages: opens the data sync dialog and lands on that page's category.
 * Shown when: the Scope menu has selected the "User" of an online remote device (the caller passes its sourceServerId at that point).
 * Settings page entries do not pass a workspace mapping (MCP does only home rewriting).
 * `onPushFinished` refreshes this page's list (the category's afterPush only refreshes the runtime state of projects already open on that device).
 */
export function useSettingsDataSyncEntry(params: {
  category: DataSyncEntryCategory;
  sourceServerId: string | null | undefined;
  onPushFinished?(): void | Promise<void>;
}): { visible: boolean; disabled: boolean; open(): void; dialog: ReactNode } {
  const entry = useDataSyncEntry({ onPushFinished: params.onPushFinished });
  const sourceServerId = entry.available ? (params.sourceServerId ?? null) : null;
  const online = useDataSyncDeviceOnline(sourceServerId);
  const { category } = params;
  const { open: openEntry } = entry;
  const open = useCallback(() => {
    if (sourceServerId) openEntry({ sourceServerId, category });
  }, [category, openEntry, sourceServerId]);
  return { visible: Boolean(sourceServerId), disabled: !online, open, dialog: entry.dialog };
}
