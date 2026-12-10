import {
  parseRemoteWorkspaceIdentity,
  type SourceServerWorkspaceHistoryEntry,
} from "@spark/shared";
import type { WorkspaceTabState } from "@/store/tabStore.js";

interface WorkspaceSourceResolutionOptions {
  workspaceHistory?: readonly SourceServerWorkspaceHistoryEntry[];
}

export function getWorkspaceSourceServerId(
  tab: Pick<WorkspaceTabState, "workspaceIdentity" | "workspacePath" | "remoteTarget">,
  options: WorkspaceSourceResolutionOptions = {},
): string | null {
  // A Direct URL Server is not in the Source management domain; an identical identity format alone cannot impersonate a Source device.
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
  // Reason for the fix: the old version's fallback compatibility keeps a route identity in lastWorkspaceSession,
  // and even after the Source Directory has confirmed the device, the sidebar would draw the same tab again as an "unidentified route".
  // Here only the exact legacy alias already persisted by the Directory is consumed, without rewriting old data and without guessing by hostname/account;
  // if generational history produces ambiguity it stays unidentified, to avoid assigning the workspace to the wrong device.
  return matchingSourceServerIds.size === 1
    ? (matchingSourceServerIds.values().next().value ?? null)
    : null;
}
