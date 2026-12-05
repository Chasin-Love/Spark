import type { WebRemoteControlDeviceGroup, KnownDevice } from "#src/web-remote-control/contract.js";

// the key name keeps the old "device name" cache, so old [mid, name] entries read out directly.
export const KNOWN_DEVICES_KEY = "spark-web-remote-device-names";
/** records are display preferences only; cap them to stop unbounded localStorage growth, evicting the longest-unupdated entries. */
export const KNOWN_DEVICES_LIMIT = 50;

type KnownDeviceStorage = Pick<Storage, "getItem" | "setItem">;

function toKnownDevice(name: string, platform: string | undefined): KnownDevice | null {
  const trimmedName = name.trim();
  const trimmedPlatform = platform?.trim();
  if (!trimmedName && !trimmedPlatform) return null;
  return {
    ...(trimmedName ? { name: trimmedName } : {}),
    ...(trimmedPlatform ? { platform: trimmedPlatform } : {}),
  };
}

/**
 * Reads this machine's remembered MID -> device name/platform.
 * the relay carries hostname and platform via auth_init.meta only while the device is online, and offline records have empty meta,
 * so this cache is the only source of offline device names and platforms; read failure or corrupted content is treated as "no device remembered".
 */
export function readKnownDevices(storage: KnownDeviceStorage): Map<string, KnownDevice> {
  const devices = new Map<string, KnownDevice>();
  try {
    const raw = storage.getItem(KNOWN_DEVICES_KEY);
    if (!raw) return devices;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return devices;
    for (const item of parsed) {
      // the old version wrote [mid, name]; the new one writes [mid, name, platform] when a platform exists.
      if (!Array.isArray(item) || (item.length !== 2 && item.length !== 3)) continue;
      const [mid, name, platform] = item as unknown[];
      if (typeof mid !== "string" || !mid || typeof name !== "string") continue;
      if (platform !== undefined && typeof platform !== "string") continue;
      const device = toKnownDevice(name, platform);
      if (device) devices.set(mid, device);
    }
  } catch {
    // environments like iOS private mode may disable storage, or old content may be invalid JSON; never block list display.
    devices.clear();
  }
  return devices;
}

/**
 * Writes back, from this refresh, device entries that have an online connection and a name or platform.
 * Map insertion order is the "most recently updated" order: delete-then-set moves a device to the end; eviction starts at the head.
 * write failures are silently ignored; the caller already has this projection and is unaffected.
 */
export function rememberKnownDevices(
  storage: KnownDeviceStorage,
  known: Map<string, KnownDevice>,
  groups: readonly WebRemoteControlDeviceGroup[],
): void {
  let touched = false;
  for (const group of groups) {
    if (group.onlineConnections.length === 0) continue;
    const device = toKnownDevice(group.name ?? "", group.platform);
    if (!device) continue;
    known.delete(group.deviceMid);
    known.set(group.deviceMid, device);
    touched = true;
  }
  if (!touched) return;
  while (known.size > KNOWN_DEVICES_LIMIT) {
    const oldest = known.keys().next().value;
    if (oldest === undefined) break;
    known.delete(oldest);
  }
  try {
    storage.setItem(
      KNOWN_DEVICES_KEY,
      JSON.stringify(
        [...known].map(([mid, device]) =>
          device.platform ? [mid, device.name ?? "", device.platform] : [mid, device.name ?? ""],
        ),
      ),
    );
  } catch {
    // a preference persistence failure affects neither this display nor the SID-isolated business state.
  }
}
