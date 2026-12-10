import type { WorkspacePurpose, SparkTaskMeta } from "@spark/shared";

export type SparkTaskListKind = "pinned" | "archived" | "timeline" | "active";
export type SparkTaskListSortBy = "created" | "updated";

export interface SparkTaskListWorkspaceScope {
  workspacePath: string;
  workspaceIdentity?: string;
  workspacePurpose?: WorkspacePurpose;
}

export interface SparkTaskListQuery {
  kind: SparkTaskListKind | "all";
  /** The host determines all scopes from the storage owner; UI-opened workspaces are not accepted as history directories. */
  workspaceScopes: SparkTaskListWorkspaceScope[] | "host";
  sortBy: SparkTaskListSortBy;
  search?: string;
  limit?: number;
  /** Only return these sessions (e.g. share management resolves jump targets by source session ID); an empty array returns an empty result. */
  taskIds?: readonly string[];
}

export type SparkTaskListItem = SparkTaskMeta & {
  searchSnippet?: string;
  searchSnippets?: string[];
};

export interface SparkTaskListResult {
  items: SparkTaskListItem[];
  total: number;
  hasMore: boolean;
}

export interface SparkWorkspaceEventSubscriptionParams {
  workspacePath: string;
  workspaceIdentity?: string;
}
