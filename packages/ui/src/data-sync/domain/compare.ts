import {
  compareSemverVersions,
  type DataSyncBlockedReason,
  type DataSyncImportMode,
  type DataSyncItemDependencies,
  type DataSyncListItem,
  type DataSyncModelOverrideSummary,
  type DeviceSyncResult,
} from "@spark/shared";

/**
 * Data sync comparison (docs/remote/data-sync.md "Row status and default selection"). Pure functions, no IO.
 * In push mode: source = this machine, target = the remote.
 */

export type DataSyncRowStatus = "push" | "update" | "difference" | "synced" | "blocked";

export type DataSyncRowNote =
  | { kind: "metadata" }
  | { kind: "version"; from: string; to: string }
  | { kind: "sourceOlder" }
  | { kind: "contentDiffers" }
  | { kind: "blocked"; reason: DataSyncBlockedReason };

export interface DataSyncRow {
  key: string;
  name: string;
  description?: string;
  status: DataSyncRowStatus;
  note: DataSyncRowNote;
  selectable: boolean;
  defaultSelected: boolean;
  importMode?: DataSyncImportMode;
  expectedTargetHash?: string;
  /** The source side's byte count, used for batched export. */
  totalBytes: number;
  /** Sub-agent category: the MCP / skills the source item references, for inline dependency hints. */
  dependencies?: DataSyncItemDependencies;
  /** Skill category: the nearest skill on the source side whose directory contains this item, used to put parent and child in the same batch on push. */
  parentKey?: string;
  /** Sub-agent category: the built-in agent's model override row. target is given only on "different" rows, to show the remote's current model. */
  builtInModelOverride?: {
    source: DataSyncModelOverrideSummary;
    target?: DataSyncModelOverrideSummary;
  };
}

export interface DataSyncHashRequests {
  sourceKeys: string[];
  targetKeys: string[];
}

const STATUS_ORDER: Record<DataSyncRowStatus, number> = {
  push: 0,
  update: 1,
  difference: 2,
  synced: 3,
  blocked: 4,
};

function signatureKey(item: DataSyncListItem): string {
  return item.signature ? `${item.signature.fileCount}:${item.signature.totalBytes}` : "";
}

/** Compared when both sides have version numbers; returns null when the version cannot decide the result (missing, equal, or unparseable). */
function compareVersions(source: DataSyncListItem, target: DataSyncListItem): number | null {
  if (!source.version || !target.version) return null;
  const result = compareSemverVersions(source.version, target.version);
  return result === null || result === 0 ? null : result;
}

function isComparable(source: DataSyncListItem, target: DataSyncListItem | undefined): boolean {
  return Boolean(target) && !source.exportBlockedReason && !target!.overwriteBlockedReason;
}

/**
 * Hash requests (performance measures 1-3): only for items both sides have and that can be synced.
 * - Target side: all computed, as the expectedTargetHash when overwriting (the optimistic concurrency baseline).
 * - Source side: computed only when signatures are equal and the version cannot decide, to judge "synced / content differs".
 * Entries whose list already carries contentHash are not requested again; when the target side cannot import the whole category, no hash is requested.
 */
export function selectDataSyncHashRequests(
  sourceItems: readonly DataSyncListItem[],
  targetItems: readonly DataSyncListItem[],
  targetBlockedReason?: DataSyncBlockedReason,
): DataSyncHashRequests {
  if (targetBlockedReason) return { sourceKeys: [], targetKeys: [] };
  const targetByKey = new Map(targetItems.map((item) => [item.key, item]));
  const sourceKeys: string[] = [];
  const targetKeys: string[] = [];
  for (const source of sourceItems) {
    const target = targetByKey.get(source.key);
    // Entries compared by version only (marketplace plugins) do not compute hashes.
    if (!target || source.versionOnly || !isComparable(source, target)) continue;
    if (!target.contentHash) targetKeys.push(source.key);
    if (
      !source.contentHash &&
      compareVersions(source, target) === null &&
      signatureKey(source) === signatureKey(target)
    ) {
      sourceKeys.push(source.key);
    }
  }
  return { sourceKeys, targetKeys };
}

function compareRow(
  source: DataSyncListItem,
  target: DataSyncListItem | undefined,
  sourceHashes: Readonly<Record<string, string>>,
  targetHashes: Readonly<Record<string, string>>,
  targetBlockedReason: DataSyncBlockedReason | undefined,
): Omit<
  DataSyncRow,
  | "key"
  | "name"
  | "description"
  | "totalBytes"
  | "dependencies"
  | "parentKey"
  | "builtInModelOverride"
> {
  const blockedReason =
    targetBlockedReason ?? source.exportBlockedReason ?? target?.overwriteBlockedReason;
  if (blockedReason) {
    return {
      status: "blocked",
      note: { kind: "blocked", reason: blockedReason },
      selectable: false,
      defaultSelected: false,
    };
  }
  if (!target) {
    return {
      status: "push",
      note: { kind: "metadata" },
      selectable: true,
      defaultSelected: true,
      importMode: "createOnly",
    };
  }
  if (source.versionOnly) return compareVersionOnlyRow(source, target);
  const expectedTargetHash = target.contentHash ?? targetHashes[source.key];
  const overwrite = {
    importMode: "overwrite" as const,
    ...(expectedTargetHash ? { expectedTargetHash } : {}),
  };
  const versionResult = compareVersions(source, target);
  if (versionResult !== null) {
    return versionResult > 0
      ? {
          status: "update",
          note: { kind: "version", from: target.version!, to: source.version! },
          selectable: true,
          defaultSelected: true,
          ...overwrite,
        }
      : {
          status: "difference",
          note: { kind: "sourceOlder" },
          selectable: true,
          defaultSelected: false,
          ...overwrite,
        };
  }
  const sourceHash = source.contentHash ?? sourceHashes[source.key];
  const sameContent =
    signatureKey(source) === signatureKey(target) &&
    Boolean(sourceHash) &&
    sourceHash === expectedTargetHash;
  return sameContent
    ? { status: "synced", note: { kind: "metadata" }, selectable: false, defaultSelected: false }
    : {
        status: "difference",
        note: { kind: "contentDiffers" },
        selectable: true,
        defaultSelected: false,
        ...overwrite,
      };
}

/**
 * Compared by version only (marketplace plugins): the same version means synced; when the remote is newer it shows a difference but is not tickable (a version cannot be specified and downgrade is not possible);
 * in other cases an update is possible only when the latest version of the target-side source happens to equal the source version, otherwise it cannot be synced.
 */
function compareVersionOnlyRow(
  source: DataSyncListItem,
  target: DataSyncListItem,
): Omit<DataSyncRow, "key" | "name" | "description" | "totalBytes"> {
  if (source.version === target.version) {
    return {
      status: "synced",
      note: { kind: "metadata" },
      selectable: false,
      defaultSelected: false,
    };
  }
  const versionResult = compareVersions(source, target);
  if (versionResult !== null && versionResult < 0) {
    return {
      status: "difference",
      note: { kind: "sourceOlder" },
      selectable: false,
      defaultSelected: false,
    };
  }
  if (!source.version || target.latestVersion !== source.version) {
    return {
      status: "blocked",
      note: { kind: "blocked", reason: "remote-latest-mismatch" },
      selectable: false,
      defaultSelected: false,
    };
  }
  return {
    status: "update",
    note: target.version
      ? { kind: "version", from: target.version, to: source.version }
      : { kind: "metadata" },
    selectable: true,
    defaultSelected: true,
    importMode: "overwrite",
  };
}

/**
 * Generate the rows of this machine's entries; entries unique to the remote are not shown and never deleted. Sort order: push → update → different → synced → cannot sync.
 * `targetBlockedReason`: the target side cannot import the whole category (for example the remote MCP uses the ~/.agents compatibility config), and all rows are unselectable.
 */
export function compareDataSyncItems(params: {
  sourceItems: readonly DataSyncListItem[];
  targetItems: readonly DataSyncListItem[];
  sourceHashes: Readonly<Record<string, string>>;
  targetHashes: Readonly<Record<string, string>>;
  targetBlockedReason?: DataSyncBlockedReason;
}): DataSyncRow[] {
  const targetByKey = new Map(params.targetItems.map((item) => [item.key, item]));
  return params.sourceItems
    .map((source) => {
      const target = targetByKey.get(source.key);
      const row = compareRow(
        source,
        target,
        params.sourceHashes,
        params.targetHashes,
        params.targetBlockedReason,
      );
      const targetOverride = row.status === "difference" ? target?.builtInModelOverride : undefined;
      return {
        key: source.key,
        name: source.name,
        ...(source.description ? { description: source.description } : {}),
        totalBytes: source.signature?.totalBytes ?? 0,
        ...(source.dependencies ? { dependencies: source.dependencies } : {}),
        ...(source.parentKey ? { parentKey: source.parentKey } : {}),
        ...(source.builtInModelOverride
          ? {
              builtInModelOverride: {
                source: source.builtInModelOverride,
                ...(targetOverride ? { target: targetOverride } : {}),
              },
            }
          : {}),
        ...row,
      };
    })
    .sort(
      (left, right) =>
        STATUS_ORDER[left.status] - STATUS_ORDER[right.status] ||
        left.name.localeCompare(right.name),
    );
}

export interface DataSyncMissingDependencies {
  mcpServers: string[];
  skills: string[];
}

/** The alignment key of the MCP and skill categories is the name trimmed and lowercased. */
function toDependencyKey(name: string): string {
  return name.trim().toLowerCase();
}

/** The entry keys of both sides of the dependency category (including each side's own items). */
export interface DataSyncDependencyKeys {
  source: ReadonlySet<string>;
  target: ReadonlySet<string>;
}

/**
 * Dependency hint: a referenced MCP / skill counts as missing on the remote only if it exists in the corresponding list on this machine and is not in the target-side list.
 * Both lists are taken from the load results of the corresponding categories in the same dialog, with no extra requests; when a category is not ready (loading or failed) pass undefined,
 * and no judgment is made for that kind. Used only for inline hints, and does not affect row status or ticking. Returns undefined when there are no missing items.
 */
export function findMissingDataSyncDependencies(
  dependencies: DataSyncItemDependencies | undefined,
  categoryKeys: {
    mcp: DataSyncDependencyKeys | undefined;
    skills: DataSyncDependencyKeys | undefined;
  },
): DataSyncMissingDependencies | undefined {
  if (!dependencies) return undefined;
  // Fix: it used to look only at the target-side list, so skills / MCP provided by built-ins and plugins, which are not in the user list, were falsely reported as missing on the remote.
  // Changed to hint only at dependencies that are in this machine's list (which the user can push in this dialog) and absent on the remote.
  const missing = (
    names: readonly string[] | undefined,
    keys: DataSyncDependencyKeys | undefined,
  ) =>
    keys
      ? (names ?? []).filter((name) => {
          const key = toDependencyKey(name);
          return keys.source.has(key) && !keys.target.has(key);
        })
      : [];
  const result = {
    mcpServers: missing(dependencies.mcpServers, categoryKeys.mcp),
    skills: missing(dependencies.skills, categoryKeys.skills),
  };
  return result.mcpServers.length > 0 || result.skills.length > 0 ? result : undefined;
}

export type DataSyncCheckState = boolean | "indeterminate";

/** Category tri-state: all tickable items selected / partial / none selected. */
export function resolveDataSyncCheckState(
  rows: readonly DataSyncRow[],
  selected: ReadonlySet<string>,
): DataSyncCheckState {
  const selectable = rows.filter((row) => row.selectable);
  const count = selectable.filter((row) => selected.has(row.key)).length;
  if (count === 0) return false;
  return count === selectable.length ? true : "indeterminate";
}

/**
 * Group by "the topmost selected ancestor": walk up the parentKey chain (passing through unselected intermediate items on the chain too),
 * and take the topmost selected item on the chain as the group head. Within a group sort by level, ancestor first; the group's bytes are the group head's bytes (a parent directory already contains its child directories).
 */
function groupRowsByTopSelectedAncestor(
  rows: readonly DataSyncRow[],
  allRows: readonly DataSyncRow[],
): Array<{ rows: DataSyncRow[]; totalBytes: number }> {
  const parentByKey = new Map(allRows.map((row) => [row.key, row.parentKey]));
  const selectedByKey = new Map(rows.map((row) => [row.key, row]));
  const groups = new Map<string, { head: DataSyncRow; members: Array<[DataSyncRow, number]> }>();
  for (const row of rows) {
    let head = row;
    let depth = 0;
    let depthToHead = 0;
    const visited = new Set([row.key]);
    for (
      let cursor = parentByKey.get(row.key);
      cursor && !visited.has(cursor);
      cursor = parentByKey.get(cursor)
    ) {
      visited.add(cursor);
      depth += 1;
      const ancestor = selectedByKey.get(cursor);
      if (ancestor) {
        head = ancestor;
        depthToHead = depth;
      }
    }
    let group = groups.get(head.key);
    if (!group) {
      group = { head, members: [] };
      groups.set(head.key, group);
    }
    group.members.push([row, depthToHead]);
  }
  return [...groups.values()].map(({ head, members }) => ({
    rows: members.sort((left, right) => left[1] - right[1]).map(([member]) => member),
    totalBytes: head.totalBytes,
  }));
}

/**
 * Batch by source byte count, each batch not exceeding the cap; a single-item cap is marked as unsyncable by the server and is not split further here.
 *
 * Fix (F2): it used to batch row by row, and when parent and child skills were both selected they could land in different batches (the parent directory's bytes include the child directory, so it easily crosses batches),
 * the child skill imported first created the parent directory on the remote, and the parent skill then failed writing into a non-empty directory. Now a child skill follows its topmost selected ancestor
 * into the same batch, ancestor first (the server lets the child skill be written with the parent directory in the same import). `allRows` is used to pass through unselected intermediate ancestors.
 */
export function chunkDataSyncRows(
  rows: readonly DataSyncRow[],
  maxBatchBytes: number | undefined,
  allRows: readonly DataSyncRow[] = rows,
): DataSyncRow[][] {
  const groups = groupRowsByTopSelectedAncestor(rows, allRows);
  if (!maxBatchBytes) return rows.length > 0 ? [groups.flatMap((group) => group.rows)] : [];
  const batches: DataSyncRow[][] = [];
  let current: DataSyncRow[] = [];
  let currentBytes = 0;
  for (const group of groups) {
    if (current.length > 0 && currentBytes + group.totalBytes > maxBatchBytes) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(...group.rows);
    currentBytes += group.totalBytes;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** Summarize the result of one push (a single category or push all), written into the device sync state. */
export function aggregateDeviceSyncResult(
  outcomes: ReadonlyArray<{ succeeded: number; failed: number }>,
): DeviceSyncResult {
  const succeeded = outcomes.reduce((total, outcome) => total + outcome.succeeded, 0);
  const failed = outcomes.reduce((total, outcome) => total + outcome.failed, 0);
  if (failed === 0) return "success";
  return succeeded === 0 ? "failed" : "partial";
}
