import {
  parseRemoteWorkspaceIdentity,
  type SourceServerConnectionStateSnapshot,
  type SourceServerManagementSnapshot,
  type SourceServerRecord,
  type SourceServerWorkspaceHistoryEntry,
  type WorkspacePurpose,
} from "@spark/shared";
import {
  buildAggregatedSourceStatusMap,
  type AggregatedSourceStatus,
} from "@/lib/remoteConnectionPresentation.js";
import { buildWorkspaceSessionKey } from "@/lib/remoteWorkspaceHistory.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";

// The old sidebar Source grouping (lib/workspaceSourceGroups.ts) went offline with the Group view; this is the only derivation in it still
// used by the remote projection, moved here to avoid keeping a 250-line dead file for 3 lines of logic.
function getWorkspaceSourceServerId(
  tab: Pick<WorkspaceTabState, "workspaceIdentity" | "workspacePath" | "remoteTarget">,
  options: { workspaceHistory?: readonly SourceServerWorkspaceHistoryEntry[] } = {},
): string | null {
  // Direct URL Server is not in the Source management domain; it cannot pass as a Source device merely because it has the same identity format.
  if (tab.remoteTarget?.kind === "server") return null;
  const parsed = tab.workspaceIdentity ? parseRemoteWorkspaceIdentity(tab.workspaceIdentity) : null;
  if (parsed?.kind === "server") return parsed.sourceServerId ?? null;

  const legacyWorkspaceIdentity = tab.workspaceIdentity?.trim();
  if (!legacyWorkspaceIdentity) return null;
  const matchingSourceServerIds = new Set(
    options.workspaceHistory
      ?.filter(
        (entry) =>
          entry.workspacePath === tab.workspacePath &&
          entry.legacyWorkspaceIdentity?.trim() === legacyWorkspaceIdentity &&
          Boolean(entry.sourceServerId?.trim()),
      )
      .map((entry) => entry.sourceServerId!.trim()) ?? [],
  );
  // Fix reason: the old version's fallback compatibility keeps the route identity in lastWorkspaceSession,
  // so even after the Source Directory has confirmed the device, the sidebar would draw the same tab again as a "route pending identification".
  // Here only the exact legacy alias already persisted by the Directory is consumed, without rewriting old data and without guessing by hostname/account;
  // if a generation-change history produces ambiguity, it stays pending identification, to avoid attributing the workspace to the wrong device.
  return matchingSourceServerIds.size === 1
    ? (matchingSourceServerIds.values().next().value ?? null)
    : null;
}

export type WorkspaceAttachmentViewState =
  | "disconnected"
  | "attaching"
  | "ready"
  | "recovering"
  | "failed";

export interface RemoteWorkspaceAttachmentFact {
  remoteSessionId: string;
  workspaceKey: string;
  sourceServerId?: string;
  state?: WorkspaceAttachmentViewState;
}

export interface RemoteDeviceView {
  sourceServerId: string;
  displayName: string;
  osUser?: string;
  hostname?: string;
  aggregatedStatus: AggregatedSourceStatus;
  profiles: SourceServerManagementSnapshot["profiles"];
  knownProjects: SourceServerWorkspaceHistoryEntry[];
}

export interface RemoteOpenWorkspaceView {
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  purpose: WorkspacePurpose;
  sourceServerId?: string;
  sourceDisplayName?: string;
  sourceStatus?: AggregatedSourceStatus;
  remoteSessionId?: string;
  attachmentState: WorkspaceAttachmentViewState;
  lastConnectionError?: string;
}

export interface RemoteExecutionContextView {
  kind: "local" | "remote";
  workspaceKey: string;
  workspacePath: string;
  workspacePurpose: WorkspacePurpose;
  sourceServerId?: string;
  sourceDisplayName?: string;
  attachmentState?: WorkspaceAttachmentViewState;
}

export interface RemoteWorkspaceProjection {
  devices: RemoteDeviceView[];
  openWorkspaces: RemoteOpenWorkspaceView[];
  projectHistory: SourceServerWorkspaceHistoryEntry[];
  executionContexts: RemoteExecutionContextView[];
}

export interface RemoteWorkspaceProjectionInput {
  managementSnapshot?: SourceServerManagementSnapshot | null;
  tabs: readonly WorkspaceTabState[];
  attachments?: readonly RemoteWorkspaceAttachmentFact[];
  remoteConversationWorkspaceBySourceServerId?: AppSettingsConversationWorkspaceMap;
}

export type AppSettingsConversationWorkspaceMap = Readonly<
  Record<string, { workspacePath: string; lastResolvedAt: number }>
>;

function stateForOpenWorkspace(
  tab: WorkspaceTabState,
  attachment: RemoteWorkspaceAttachmentFact | undefined,
  sourceStatus: AggregatedSourceStatus | undefined,
): WorkspaceAttachmentViewState {
  if (attachment?.state) return attachment.state;
  if (!tab.remoteSessionId) return "disconnected";
  if (sourceStatus === "offline" || sourceStatus === "failed") return "disconnected";
  // remoteSessionId only means a logical session exists; without a trusted attachment fact it may still be in
  // bind/reattach, and "Source online" must not be projected early as workspace ready.
  return "attaching";
}

export function isRemoteWorkspaceTab(tab: WorkspaceTabState): boolean {
  return Boolean(tab.remoteSessionId || tab.remoteTarget || tab.workspaceIdentity);
}

export function buildRemoteWorkspaceProjection(
  input: RemoteWorkspaceProjectionInput,
): RemoteWorkspaceProjection {
  const snapshot = input.managementSnapshot ?? null;
  const statuses = buildAggregatedSourceStatusMap(snapshot);
  const serverById = new Map(
    snapshot?.servers.map((server) => [server.sourceServerId, server]) ?? [],
  );
  const attachments = input.attachments ?? [];
  const attachmentBySessionId = new Map(
    attachments.map((attachment) => [attachment.remoteSessionId, attachment]),
  );
  const attachmentByWorkspaceKey = new Map(
    attachments.map((attachment) => [attachment.workspaceKey, attachment]),
  );

  const devices = (snapshot?.servers ?? []).map((server: SourceServerRecord) => ({
    sourceServerId: server.sourceServerId,
    displayName: server.displayName,
    ...(server.osUser ? { osUser: server.osUser } : {}),
    ...(server.hostname ? { hostname: server.hostname } : {}),
    aggregatedStatus: statuses.get(server.sourceServerId) ?? "offline",
    profiles: (snapshot?.profiles ?? []).filter(
      (profile) =>
        profile.sourceServerId === server.sourceServerId && profile.lifecycleState !== "retired",
    ),
    knownProjects: (snapshot?.workspaceHistory ?? []).filter(
      (entry) =>
        entry.sourceServerId === server.sourceServerId &&
        input.remoteConversationWorkspaceBySourceServerId?.[server.sourceServerId]
          ?.workspacePath !== entry.workspacePath,
    ),
  }));

  // Bug root cause: Projection used to treat a local tab as an open remote workspace as well,
  // and then projected it as disconnected because it has no remoteSessionId. openWorkspaces is the remote set,
  // and a local tab must stay only in executionContexts, to keep future consumers from treating a local workspace as a disconnected device.
  const remoteTabs = input.tabs.filter(isRemoteWorkspaceTab);
  const openWorkspaces = remoteTabs.map((tab): RemoteOpenWorkspaceView => {
    const workspaceKey = buildWorkspaceSessionKey(tab);
    const sourceServerId = getWorkspaceSourceServerId(tab, {
      workspaceHistory: snapshot?.workspaceHistory,
    });
    const source = sourceServerId ? serverById.get(sourceServerId) : undefined;
    const sourceStatus = sourceServerId ? statuses.get(sourceServerId) : undefined;
    const attachment =
      (tab.remoteSessionId ? attachmentBySessionId.get(tab.remoteSessionId) : undefined) ??
      attachmentByWorkspaceKey.get(workspaceKey);
    return {
      workspaceKey,
      workspacePath: tab.workspacePath,
      ...(tab.workspaceIdentity ? { workspaceIdentity: tab.workspaceIdentity } : {}),
      purpose: tab.workspacePurpose ?? "project",
      ...(sourceServerId ? { sourceServerId } : {}),
      ...(source?.displayName ? { sourceDisplayName: source.displayName } : {}),
      ...(sourceStatus ? { sourceStatus } : {}),
      ...(tab.remoteSessionId ? { remoteSessionId: tab.remoteSessionId } : {}),
      attachmentState: stateForOpenWorkspace(tab, attachment, sourceStatus),
    };
  });

  const projectHistory = (snapshot?.workspaceHistory ?? []).filter(
    (entry) =>
      entry.sourceServerId === undefined ||
      input.remoteConversationWorkspaceBySourceServerId?.[entry.sourceServerId]?.workspacePath !==
        entry.workspacePath,
  );

  const openWorkspaceByKey = new Map(
    openWorkspaces.map((workspace) => [workspace.workspaceKey, workspace]),
  );
  const executionContexts: RemoteExecutionContextView[] = input.tabs.map((tab) => {
    const open = isRemoteWorkspaceTab(tab)
      ? openWorkspaceByKey.get(buildWorkspaceSessionKey(tab))
      : undefined;
    return {
      kind: isRemoteWorkspaceTab(tab) ? "remote" : "local",
      workspaceKey: buildWorkspaceSessionKey(tab),
      workspacePath: tab.workspacePath,
      workspacePurpose: tab.workspacePurpose ?? "project",
      ...(open?.sourceServerId ? { sourceServerId: open.sourceServerId } : {}),
      ...(open?.sourceDisplayName ? { sourceDisplayName: open.sourceDisplayName } : {}),
      ...(open ? { attachmentState: open.attachmentState } : {}),
    };
  });

  return { devices, openWorkspaces, projectHistory, executionContexts };
}

export function resolveSourceStatus(
  snapshot: SourceServerManagementSnapshot | null | undefined,
  sourceServerId: string,
): AggregatedSourceStatus {
  return buildAggregatedSourceStatusMap(snapshot).get(sourceServerId) ?? "offline";
}

export function isSourceConnectionStateOnline(
  states: readonly SourceServerConnectionStateSnapshot[],
  sourceServerId: string,
): boolean {
  return states.some(
    (state) => state.sourceServerId === sourceServerId && state.state === "online",
  );
}
