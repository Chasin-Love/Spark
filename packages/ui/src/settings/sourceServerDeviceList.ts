/** Input of the device list "recently used" sorting (RDUX-13). */
export interface SourceServerDeviceRecency {
  sourceServerId: string;
  online: boolean;
  /** The newer of the last online time and the last opened project; 0 when unknown. */
  lastUsedAt: number;
}

/** Online devices first, the rest in descending order of recent use; with equal times the snapshot order is kept. */
export function rankSourceServerDevicesByRecentUse(
  devices: readonly SourceServerDeviceRecency[],
): string[] {
  return devices
    .map((device, index) => ({ device, index }))
    .sort(
      (left, right) =>
        Number(right.device.online) - Number(left.device.online) ||
        right.device.lastUsedAt - left.device.lastUsedAt ||
        left.index - right.index,
    )
    .map(({ device }) => device.sourceServerId);
}

/**
 * Frozen sorting: sorted once when first ready; afterward state changes do not move positions, newly appeared devices in the snapshot are inserted at the top,
 * and removed devices are simply deleted. When there is no change the original array reference is returned, for render-time derived state to judge whether an update is needed.
 */
export function reconcileSourceServerDeviceOrder(
  previous: readonly string[] | null,
  devices: readonly SourceServerDeviceRecency[],
): readonly string[] {
  if (!previous) return rankSourceServerDevicesByRecentUse(devices);
  const known = new Set(previous);
  const present = new Set(devices.map((device) => device.sourceServerId));
  const added = devices
    .map((device) => device.sourceServerId)
    .filter((sourceServerId) => !known.has(sourceServerId));
  const kept = previous.filter((sourceServerId) => present.has(sourceServerId));
  if (added.length === 0 && kept.length === previous.length) return previous;
  return [...added, ...kept];
}

/** The search term, after trimming leading and trailing whitespace, matches any field by case-insensitive containment; an empty search term matches all. */
export function matchesSourceServerDeviceSearch(
  query: string,
  fields: readonly (string | undefined)[],
): boolean {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return true;
  return fields.some((field) => field?.toLocaleLowerCase().includes(needle));
}
