import { mkdir } from "node:fs/promises";
import { join, normalize } from "node:path";
import { ExtensionError } from "@spark/shared/extension-host";
import type { AppProjectRef } from "@spark/session-control/contracts";
import type { IProjectService, VirtualProject } from "#src/project/contract.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";

// Plugin project (docs/plugins/extension-host.md section 17.4, implemented in P3c-2): where an extension's createSession goes when it carries no project.
//
//   ensure(pluginId)
//     ├─ the same plugin has only one in flight at a time, and concurrent calls share it
//     ├─ workspace = <dataPath>/workspace; mkdir -p (done every time, and rebuilt if the directory was deleted)
//     ├─ readProjects() finds a local, non-deleted project whose roots contain workspace (primary directory first) -- found -> use it
//     └─ none -> saveProject({ name: plugin name, roots: [workspace], primaryRoot: workspace })
//
// The project store is the only source of truth (found by directory, with no separate mapping stored): the database is written only by the existing project service, and this module does not touch the database (user decision).

/** The only directory of the plugin project (H7): workspace under the plugin data directory, and the session cwd is it. */
export const PLUGIN_WORKSPACE_DIRNAME = "workspace";

export interface PluginProjectSource {
  /** Project name: the plugin name in the static table. */
  name: string;
  /** The data directory of H6 (from the CLI's plugins/list); defaults to absent when an old CLI does not report it. */
  dataPath?: string;
}

export interface PluginProjectsDeps {
  projects: Pick<IProjectService, "readProjects" | "saveProject">;
  /** The plugin's current name and data directory (the same static table and extension declaration); returns null when the plugin is not in it. */
  plugin(pluginId: string): PluginProjectSource | null;
  /** The source id of the local Host, written into the project reference (consistent with the reference returned by ListProjects). */
  sourceServerId(): string | undefined;
  logger: Pick<ServiceLogger, "info" | "debug" | "warn">;
}

export interface PluginProjects {
  /** Return the reference of the plugin project; when there is none (or it was removed), create one through the project service. */
  ensure(pluginId: string): Promise<AppProjectRef>;
  /**
   * The ids of plugin projects (read only, nothing created): local, non-deleted projects whose directories contain the plugin workspace. Answering approvals and switching permission mode
   * are open only to sessions in these projects (section 17.12). An empty set when there is no data directory or no project yet.
   */
  projectIds(pluginId: string): Promise<ReadonlySet<string>>;
}

function pluginProjectCandidates(
  projects: readonly VirtualProject[],
  workspace: string,
): VirtualProject[] {
  return projects.filter(
    (project) =>
      !project.deleted && project.roots.some((root) => normalize(root.rootPath) === workspace),
  );
}

function findPluginProject(
  projects: readonly VirtualProject[],
  workspace: string,
): VirtualProject | undefined {
  const candidates = pluginProjectCandidates(projects, workspace);
  return (
    candidates.find((project) =>
      project.roots.some((root) => root.isPrimary && normalize(root.rootPath) === workspace),
    ) ?? candidates[0]
  );
}

export function createPluginProjects(deps: PluginProjectsDeps): PluginProjects {
  const inFlight = new Map<string, Promise<AppProjectRef>>();

  const resolve = async (pluginId: string): Promise<AppProjectRef> => {
    const plugin = deps.plugin(pluginId);
    if (!plugin?.dataPath)
      throw new ExtensionError("unavailable", "the plugin data path is unavailable");
    const workspace = normalize(join(plugin.dataPath, PLUGIN_WORKSPACE_DIRNAME));
    // saveProject checks that the directory exists before submitting; if an existing project's directory was deleted it must also be rebuilt, otherwise the project service rejects the invalid primary directory when creating a session.
    await mkdir(workspace, { recursive: true });
    const sourceServerId = deps.sourceServerId();
    const ref = (projectId: string): AppProjectRef => ({
      kind: "app",
      projectId,
      ...(sourceServerId ? { sourceServerId } : {}),
    });
    const existing = findPluginProject(await deps.projects.readProjects(), workspace);
    if (existing) {
      deps.logger.debug(
        undefined,
        `plugin project reused plugin=${pluginId} project=${existing.id}`,
      );
      return ref(existing.id);
    }
    const created = await deps.projects.saveProject({
      name: plugin.name,
      roots: [workspace],
      primaryRoot: workspace,
    });
    deps.logger.info(undefined, `plugin project created plugin=${pluginId} project=${created.id}`);
    return ref(created.id);
  };

  return {
    async projectIds(pluginId) {
      const plugin = deps.plugin(pluginId);
      if (!plugin?.dataPath) return new Set();
      const workspace = normalize(join(plugin.dataPath, PLUGIN_WORKSPACE_DIRNAME));
      // The same rule as ensure (by directory, the project store being the only source of truth); here no directory is created and no new project is created.
      return new Set(
        pluginProjectCandidates(await deps.projects.readProjects(), workspace).map(
          (project) => project.id,
        ),
      );
    },
    ensure(pluginId) {
      const current = inFlight.get(pluginId);
      if (current) return current;
      const next = resolve(pluginId).finally(() => {
        if (inFlight.get(pluginId) === next) inFlight.delete(pluginId);
      });
      inFlight.set(pluginId, next);
      return next;
    },
  };
}
