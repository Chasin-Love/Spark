import { useEffect, useMemo, useState } from "react";
import type { WorkspaceFileEntry } from "@spark/shared";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { buildFileMentionMarkdown } from "@/mentions/mentionMarkdown.js";
import { WORKSPACE_FILE_SEARCH_DISPLAY_CAP } from "@spark/shared/workspaceFileSearch";
import { getMentionGroupLimitForQuery } from "@/mentions/mentionSearch.js";
import type { MentionCategoryResult, MentionItem } from "@/mentions/mentionTypes.js";

export function isLocalWorkspaceForFileMentionIndex(workspaceIdentity?: string): boolean {
  return !workspaceIdentity?.trim();
}

type ProjectFileEntry = WorkspaceFileEntry & {
  rootPath?: string;
  rootName?: string;
  mentionPath?: string;
};

function mapWorkspaceFileToMentionItem(entry: ProjectFileEntry): MentionItem {
  const mentionPath = entry.mentionPath ?? entry.relativePath;
  return {
    id: `file:${entry.path}`,
    category: "files",
    label: entry.name,
    description: entry.relativePath,
    value: mentionPath,
    // Bugfix: the standard serialization format of a file mention must stay `[filename](path)`,
    // previously the whole relativePath was mistakenly used as the link text, so the echo after sending and the copied content both degraded to "a long path as the title".
    // It is restored to use only the basename as the label, with the path only in the link target, consistent with the input box node style.
    markdown: buildFileMentionMarkdown(mentionPath, entry.name, entry.type),
    keywords: [entry.relativePath, entry.path],
    data: {
      kind: entry.type,
      path: entry.path,
      relativePath: entry.relativePath,
      rootName: entry.rootName,
    },
  };
}

function normalizeRefreshQuery(query: string): string {
  return query.trim().toLowerCase();
}

/** When the previous result belongs to the same lifecycle and the same query and has returned successfully, it continues to be shown during a refresh. */
function isRevalidation<TScope extends { lifecycle: object }>(
  previous: {
    scope: TScope;
    query: string;
    limit: number;
    loading: boolean;
    error: Error | null;
  } | null,
  scope: TScope,
  query: string,
  limit: number,
): previous is NonNullable<typeof previous> {
  return (
    previous !== null &&
    previous.scope !== scope &&
    previous.scope.lifecycle === scope.lifecycle &&
    previous.query === query &&
    previous.limit === limit &&
    !previous.loading &&
    previous.error === null
  );
}

export function useFileMentionProvider(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  query: string,
  enabled: boolean,
  emptyText: string,
  title: string,
  defaultPreviewLimit?: number,
  context?: { sessionId?: string | null; projectId?: string | null },
): MentionCategoryResult {
  const { services } = useWorkspaceServicesResolution(workspacePath, undefined, workspaceIdentity);
  const { fileService, projectService } = services;
  const sessionId = context?.sessionId;
  const projectId = context?.projectId;
  const [projectRevision, setProjectRevision] = useState(0);
  useEffect(() => {
    const subscription = services.broadcastService.onMessage((event) => {
      if (event.channel === "state:projects") setProjectRevision((value) => value + 1);
    });
    return () => subscription.dispose();
  }, [services]);
  const limit =
    getMentionGroupLimitForQuery(query, defaultPreviewLimit) ?? WORKSPACE_FILE_SEARCH_DISPLAY_CAP;
  // The connection instance is also part of the scope: a remote reconnect with the same path must not accept query results from the old Host.
  const lifecycle = useMemo(
    () => ({}),
    [fileService, projectService, workspacePath, workspaceIdentity, enabled, sessionId, projectId],
  );
  // A project change only starts one re-query (revalidate) within the same lifecycle, and does not switch the scope.
  const scope = useMemo(
    () => ({
      lifecycle,
      error: null as Error | null,
      lastMissQuery: null as string | null,
    }),
    [lifecycle, projectRevision],
  );
  const [result, setResult] = useState<{
    scope: typeof scope;
    query: string;
    limit: number;
    entries: ProjectFileEntry[];
    loading: boolean;
    error: Error | null;
  } | null>(null);

  useEffect(() => {
    // The error state waits for the panel/workspace/connection lifecycle to reset, to avoid a query change triggering a failure retry loop.
    if (!enabled || scope.error) return;
    let active = true;
    // Bug root cause (ZCT-2122356778527907840): state:projects arrives frequently because of background task state changes,
    // and previously each time the result was first cleared to a loading placeholder, the list height collapsed, and the position the user had scrolled to in the middle was lost.
    // Fix: a refresh of the same lifecycle and the same query keeps the previous result, and replaces it as a whole when the new result comes back.
    setResult((previous) =>
      isRevalidation(previous, scope, query, limit)
        ? previous
        : { scope, query, limit, entries: [], loading: true, error: null },
    );
    const readRoots = async () => {
      if ((sessionId || projectId) && !projectService)
        throw new Error("project.service-unavailable");
      if (sessionId)
        return (
          await projectService!.resolveSessionDirectories({
            taskId: sessionId,
            workspacePath,
            workspaceIdentity,
          })
        ).additionalDirectories;
      if (projectId) {
        const project = (await projectService!.readProjects()).find(
          (project) => project.id === projectId,
        );
        if (!project) throw new Error("project.not-found");
        return project.roots.map((root) => root.rootPath);
      }
      return [];
    };
    const read = async (refresh = false): Promise<ProjectFileEntry[]> => {
      const roots = [...new Set([workspacePath, ...(await readRoots())])];
      if (!active) return [];
      const results = await Promise.all(
        roots.map(async (rootPath) =>
          (
            await fileService.searchWorkspaceFiles({
              rootPath,
              workspaceIdentity,
              query,
              limit,
              ...(refresh ? { refresh: true } : {}),
            })
          ).map((entry) => ({
            ...entry,
            rootPath,
            rootName: rootPath.split(/[\\/]/).filter(Boolean).at(-1) ?? rootPath,
            mentionPath: rootPath === workspacePath ? entry.relativePath : entry.path,
          })),
        ),
      );
      const unique = new Map<string, ProjectFileEntry>();
      for (const entry of results.flat())
        if (!unique.has(entry.path)) unique.set(entry.path, entry);
      return [...unique.values()].slice(0, limit);
    };
    const search = async () => {
      try {
        let entries = await read();
        if (!active) return;
        const normalizedQuery = normalizeRefreshQuery(query);
        if (entries.length === 0 && normalizedQuery && scope.lastMissQuery !== normalizedQuery) {
          scope.lastMissQuery = normalizedQuery;
          // A re-scan after no hits must bypass the Host TTL, otherwise a new external file would never be visible within the cache validity period.
          entries = await read(true);
          if (!active) return;
        }
        setResult({ scope, query, limit, entries, loading: false, error: null });
      } catch (error) {
        if (!active) return;
        scope.error = error instanceof Error ? error : new Error(String(error));
        setResult({ scope, query, limit, entries: [], loading: false, error: scope.error });
      }
    };
    void search();
    // Any change to the query, workspace, connection or panel lifecycle invalidates async responses already sent.
    return () => {
      active = false;
    };
  }, [
    enabled,
    fileService,
    projectService,
    workspacePath,
    workspaceIdentity,
    sessionId,
    projectId,
    query,
    limit,
    scope,
  ]);

  const current =
    enabled &&
    ((result?.scope === scope && result.query === query && result.limit === limit) ||
      isRevalidation(result, scope, query, limit));
  const items = useMemo(
    () => (current ? result.entries.map(mapWorkspaceFileToMentionItem) : []),
    [current, result],
  );
  return {
    items,
    loading: enabled && !scope.error && (!current || result.loading),
    error: enabled ? scope.error : null,
    emptyText,
    title,
  };
}
