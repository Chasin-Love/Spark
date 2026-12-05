import type {
  ComposerMentionGroup,
  ExtensionLauncherViewItem,
  ExtensionProblem,
  ExtensionSlotEntry,
  ExtensionSlotsSources,
  ExtensionViewSidePaneTab,
  FileViewerRoute,
  NavPrimaryItem,
} from "@/extension-slots/contract.js";
import {
  findStaticView,
  isExtensionTargetKind,
  mergeSlotValues,
  workspaceScopeKey,
  type ExtensionRunStatus,
  type ExtensionSlotId,
  type ExtensionStaticTable,
  type LocalizedText,
  type ResolvedScope,
  type SlotScopeKey,
  type StaticView,
  type WorkspaceRef,
} from "@spark/shared/extension-host";

// Pure function: static table ⊕ running state ⊕ dynamic values → the entries a slot renders (docs/plugins/extension-host.md §16.1).
// Each of the three pieces of data has a single owner (static table: Window Host; running state and dynamic values: extension process; extension process state: Main),
// and this only merges the latest copy and holds no state.

export interface SlotRenderScope {
  workspace: WorkspaceRef | null;
  sessionId: string | null;
}

/** Scope keys merged at render time, from low to high: App → workspace → session. */
export function slotScopeKeys(scope: SlotRenderScope): SlotScopeKey[] {
  const keys: SlotScopeKey[] = ["app"];
  if (scope.workspace) keys.push(workspaceScopeKey(scope.workspace));
  if (scope.sessionId) keys.push(`session:${scope.sessionId}`);
  return keys;
}

function runStatusOf(
  sources: ExtensionSlotsSources,
  pluginId: string,
): ExtensionRunStatus | undefined {
  return sources.snapshot?.extensions.find((entry) => entry.pluginId === pluginId);
}

/**
 * The entries a slot currently shows, sorted by order and id. Static entries are still returned as usual when the extension process has stopped:
 * entries whose target is in the extension process (view, command) carry hostStopped, and the slot component shows "Extension stopped" and reload.
 * Entries of extensions that failed to activate, are waiting for activation confirmation or chose not to activate are not returned (the launch page has a separate row); entries whose dynamic value has visible=false are not returned.
 */
export function selectSlotEntries(
  sources: ExtensionSlotsSources,
  slot: ExtensionSlotId,
  scope: SlotRenderScope,
): ExtensionSlotEntry[] {
  const table = sources.table;
  if (!table) return [];
  const keys = slotScopeKeys(scope);
  const hostStopped = sources.status?.state === "stopped";
  const entries: ExtensionSlotEntry[] = [];
  for (const plugin of table.plugins) {
    for (const item of plugin.slotItems) {
      if (item.slot !== slot) continue;
      const extensionTarget = isExtensionTargetKind(item.target.kind);
      if (extensionTarget && runStatusOf(sources, plugin.pluginId)?.state === "failed") continue;
      // Waiting for activation confirmation after a store install, or the user chose not to activate (§17.7): it is not in the extension process, so view / command entries cannot open.
      if (extensionTarget && plugin.activation) continue;
      const value = mergeSlotValues(sources.snapshot?.values[item.id], keys);
      if (value.visible === false) continue;
      entries.push({
        item,
        pluginName: plugin.name,
        value,
        hostStopped: extensionTarget && hostStopped,
      });
    }
  }
  return entries.sort((a, b) => a.item.order - b.item.order || a.item.id.localeCompare(b.item.id));
}

/** composer.status is shown only when text is set (when the extension process stops, dynamic values are cleared with it, so the entry is not shown). */
export function selectComposerStatusEntries(
  sources: ExtensionSlotsSources,
  scope: SlotRenderScope,
): ExtensionSlotEntry[] {
  return selectSlotEntries(sources, "composer.status", scope).filter(({ value }) =>
    Boolean(value.text),
  );
}

/**
 * Scope for running commands from the composer: the current session (a draft uses its warm-up session); the workspace when there is no session; App when there is neither.
 * Shared by the composer.status click and the composer.mention query.
 */
export function composerCommandScope(
  workspace: WorkspaceRef | null,
  sessionId: string | null,
): ResolvedScope {
  if (workspace && sessionId) return { kind: "session", workspace, sessionId };
  if (workspace) return { kind: "workspace", workspace };
  return { kind: "app" };
}

/** One composer.mention entry: static declaration ⊕ group name ⊕ whether the extension process has stopped. */
export type ComposerMentionEntry = Pick<
  ComposerMentionGroup,
  "itemId" | "pluginId" | "pluginName" | "title"
> & {
  target: { kind: "command" | "tool"; id: string };
  hostStopped: boolean;
};

/**
 * composer.mention entries (§16.6), sorted by order and id. Group name: entry title → command title (command) → plugin name.
 * Entries whose dynamic value has visible=false, and command entries of extensions that failed to activate, are not returned (selectSlotEntries).
 */
export function selectComposerMentionEntries(
  sources: ExtensionSlotsSources,
  scope: SlotRenderScope,
): ComposerMentionEntry[] {
  return selectSlotEntries(sources, "composer.mention", scope).flatMap(
    ({ item, pluginName, hostStopped }) => {
      const kind = item.target.kind;
      if (kind !== "command" && kind !== "tool") return [];
      const extension = sources.table?.plugins.find(
        (plugin) => plugin.pluginId === item.pluginId,
      )?.extension;
      const command =
        kind === "command" && extension?.state === "ok"
          ? extension.commands.find((candidate) => candidate.id === item.target.id)
          : undefined;
      return [
        {
          itemId: item.id,
          pluginId: item.pluginId,
          pluginName,
          title: item.title ?? command?.title ?? pluginName,
          target: { kind, id: item.target.id },
          hostStopped,
        },
      ];
    },
  );
}

/** View entries of the launch page: when title and icon are missing, they come from the view declaration. */
export function selectLauncherViewItems(
  sources: ExtensionSlotsSources,
  scope: SlotRenderScope,
): ExtensionLauncherViewItem[] {
  return selectSlotEntries(sources, "sidePane.launcher", scope).flatMap(
    ({ item, pluginName, value, hostStopped }) => {
      const view = findStaticView(sources.table, item.target.id);
      if (!view) return [];
      const icon = item.icon ?? view.icon;
      return [
        {
          itemId: item.id,
          viewId: view.id,
          title: item.title ?? view.title,
          ...(icon ? { icon } : {}),
          pluginName,
          ...(value.tooltip ? { tooltip: value.tooltip } : {}),
          hostStopped,
        },
      ];
    },
  );
}

/**
 * Launch page problem rows: at most one per plugin. Priority: manifest extension invalid / incompatible → activation failure →
 * unavailable slot entries (shows the field path of the first one). Still shown as usual when the extension process has stopped (the data comes from the static table).
 */
export function selectExtensionProblems(sources: ExtensionSlotsSources): ExtensionProblem[] {
  const problems: ExtensionProblem[] = [];
  for (const plugin of sources.table?.plugins ?? []) {
    const base = {
      pluginId: plugin.pluginId,
      name: plugin.name,
      ...(plugin.version ? { version: plugin.version } : {}),
    };
    const extension = plugin.extension;
    if (extension?.state === "invalid") {
      problems.push({ ...base, state: "invalid", reason: extension.reason, path: extension.path });
      continue;
    }
    if (extension?.state === "incompatible") {
      problems.push({ ...base, state: "incompatible", reason: extension.reason });
      continue;
    }
    const run = runStatusOf(sources, plugin.pluginId);
    if (run?.state === "failed") {
      problems.push({ ...base, state: "failed", reason: run.reason ?? "" });
      continue;
    }
    const first = plugin.problems[0];
    if (first) problems.push({ ...base, state: "invalid", reason: first.reason, path: first.path });
  }
  return problems.sort((a, b) => a.name.localeCompare(b.name));
}

/** Views of all valid, compatible extensions in the static table. */
export function selectStaticViews(table: ExtensionStaticTable | null): StaticView[] {
  return (table?.plugins ?? []).flatMap((plugin) =>
    plugin.extension?.state === "ok" ? plugin.extension.views : [],
  );
}

/** Plugin ids are compared by code point: the sort result does not depend on the runtime's locale (§16.5 "lexicographic order"). */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * nav.primary entries (§16.4). Navigation is App-level: dynamic values merge by the App scope only.
 * When the title is missing, it falls back to the view title (view target), then the plugin name; a view target whose view declaration cannot be found is not shown.
 */
export function selectNavPrimaryItems(sources: ExtensionSlotsSources): NavPrimaryItem[] {
  return selectSlotEntries(sources, "nav.primary", { workspace: null, sessionId: null }).flatMap(
    ({ item, pluginName, value, hostStopped }) => {
      const kind = item.target.kind;
      if (kind !== "view" && kind !== "surface") return [];
      const view = kind === "view" ? findStaticView(sources.table, item.target.id) : undefined;
      if (kind === "view" && !view) return [];
      const icon = item.icon ?? view?.icon;
      return [
        {
          itemId: item.id,
          pluginId: item.pluginId,
          pluginName,
          title: item.title ?? view?.title ?? pluginName,
          ...(icon ? { icon } : {}),
          ...(value.tooltip ? { tooltip: value.tooltip } : {}),
          // Unread marker (§18.1 H11): the snapshot is cleared when the extension process stops, and the marker disappears with it.
          ...(value.badge !== undefined ? { badge: value.badge } : {}),
          target: { kind, id: item.target.id },
          hostStopped,
        },
      ];
    },
  );
}

/** Sorted after resolving titles in the current language; ties by plugin id. */
export function sortNavPrimaryItems(
  items: readonly NavPrimaryItem[],
  locale: string,
): Array<NavPrimaryItem & { label: string }> {
  return items
    .map((item) => ({
      ...item,
      label: resolveLocalizedText(item.title, locale) || item.pluginName,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, locale) || compareIds(a.pluginId, b.pluginId));
}

/**
 * file.viewer lookup (§16.5): it matches when the lowercase file name ends with one of the entry's extensions. For each plugin the first
 * matching entry is taken (selectSlotEntries has already sorted by order and id); with several plugins, the first by lexicographic plugin id is taken,
 * and `others` are the plugin ids that lost (for the conflict log). When the extension process has stopped, view entries cannot open and do not take part in the selection.
 */
export function selectFileViewer(
  sources: ExtensionSlotsSources,
  fileName: string,
  workspace: WorkspaceRef | null,
): { route: FileViewerRoute; others: string[] } | null {
  const name = fileName.toLowerCase();
  const byPlugin = new Map<string, FileViewerRoute>();
  for (const { item, hostStopped } of selectSlotEntries(sources, "file.viewer", {
    workspace,
    sessionId: null,
  })) {
    if (byPlugin.has(item.pluginId) || hostStopped) continue;
    const kind = item.target.kind;
    if (kind !== "view" && kind !== "surface") continue;
    const matches = (item.fileExtensions ?? []).some(
      (extension) => name.length > extension.length && name.endsWith(extension),
    );
    if (!matches) continue;
    const view = kind === "view" ? findStaticView(sources.table, item.target.id) : undefined;
    if (kind === "view" && !view) continue;
    byPlugin.set(item.pluginId, {
      itemId: item.id,
      pluginId: item.pluginId,
      target: { kind, id: item.target.id },
      ...(view ? { view } : {}),
    });
  }
  const [winner, ...others] = [...byPlugin.keys()].sort(compareIds);
  if (!winner) return null;
  return { route: byPlugin.get(winner)!, others };
}

/**
 * view viewer tab of file.viewer (§16.5): one per file, the id carries the workspace-relative path, and opening the same file again focuses it;
 * the title is the file name; input is passed to the view instance's view.input. path is a workspace-relative posix path.
 */
export function buildFileViewerTab(
  view: StaticView,
  file: { path: string; workspace: WorkspaceRef },
): ExtensionViewSidePaneTab {
  return {
    id: `extension-view:${view.id}:file:${file.path}`,
    type: "extension-view",
    viewId: view.id,
    title: file.path.split("/").pop() || file.path,
    ...(view.icon ? { icon: view.icon } : {}),
    input: { kind: "file", path: file.path, workspace: file.workspace },
  };
}

/** A title is a string or a map by language: exact language → same primary language → en-US → first entry. */
export function resolveLocalizedText(text: LocalizedText | undefined, locale: string): string {
  if (!text) return "";
  if (typeof text === "string") return text;
  const language = locale.split("-")[0];
  return (
    text[locale] ??
    Object.entries(text).find(([key]) => key.split("-")[0] === language)?.[1] ??
    text["en-US"] ??
    Object.values(text)[0] ??
    ""
  );
}
