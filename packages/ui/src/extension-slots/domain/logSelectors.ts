import {
  EXTENSION_LOG_BUFFER_LIMIT,
  type ExtensionLogEntry,
  type ExtensionLogLevel,
} from "@spark/shared/extension-host";
import type {
  ExtensionLogLevelFilter,
  ExtensionLogSourceFilter,
} from "@/extension-slots/contract.js";

// Pure functions of the logs tab (docs/plugins/extension-host.md §16.8): merge, filter, format. They do not read the store and do no IO.

const LEVEL_RANK: Record<ExtensionLogLevel, number> = { info: 0, warn: 1, error: 2 };
const MIN_LEVEL_RANK: Record<ExtensionLogLevelFilter, number> = { all: 0, warn: 1, error: 2 };

/** Appends deduplicated entries in ascending seq order, keeping only the latest limit entries (the same cap as Main's buffer). */
export function appendExtensionLogs(
  current: readonly ExtensionLogEntry[],
  incoming: readonly ExtensionLogEntry[],
  limit: number = EXTENSION_LOG_BUFFER_LIMIT,
): ExtensionLogEntry[] {
  const next = current.length === 0 ? [...incoming] : [...current, ...incoming];
  return next.length > limit ? next.slice(next.length - limit) : next;
}

export function filterExtensionLogs(
  entries: readonly ExtensionLogEntry[],
  source: ExtensionLogSourceFilter,
  level: ExtensionLogLevelFilter,
): ExtensionLogEntry[] {
  const minRank = MIN_LEVEL_RANK[level];
  const pluginId = source.startsWith("plugin:") ? source.slice("plugin:".length) : null;
  return entries.filter((entry) => {
    if (LEVEL_RANK[entry.level] < minRank) return false;
    if (source === "host") return entry.pluginId === undefined;
    if (pluginId !== null) return entry.pluginId === pluginId;
    return true;
  });
}

/** Plugin ids that appear in the current entries (the options of the source filter), in lexicographic order. */
export function listExtensionLogPlugins(entries: readonly ExtensionLogEntry[]): string[] {
  const ids = new Set<string>();
  for (const entry of entries) if (entry.pluginId) ids.add(entry.pluginId);
  return [...ids].sort();
}

const pad = (value: number, width = 2) => String(value).padStart(width, "0");

/** Local time `HH:MM:SS.mmm`: a fixed-width column that does not change with the language. */
export function formatExtensionLogTime(ts: number): string {
  const date = new Date(ts);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/** Text for copying: each line is `time level [source] message`; for rows with no plugin id the source is hostLabel. */
export function formatExtensionLogsForCopy(
  entries: readonly ExtensionLogEntry[],
  hostLabel: string,
): string {
  return entries
    .map(
      (entry) =>
        `${formatExtensionLogTime(entry.ts)} ${entry.level.toUpperCase()} [${entry.pluginId ?? `${hostLabel} gen=${entry.gen}`}] ${entry.message}`,
    )
    .join("\n");
}
