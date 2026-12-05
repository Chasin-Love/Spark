import type { WebRemoteControlRelayV2Device } from "@spark/shared/web-remote-relay";
import type { KnownDevice, WebRemoteControlDeviceGroup } from "#src/web-remote-control/contract.js";

/**
 * MID only drives device display; all online SIDs are kept, and connection and business state stay isolated by SID.
 * knownDevices is this machine's remembered MID -> device name/platform: offline records have empty meta, so it is the only way to show name and platform icon.
 */
export function groupWebRemoteControlDevices(
  records: WebRemoteControlRelayV2Device[],
  locale: string,
  knownDevices: ReadonlyMap<string, KnownDevice> = new Map(),
): WebRemoteControlDeviceGroup[] {
  const collator = new Intl.Collator(locale);
  // the display name prefers the record's own meta.name, falling back to the remembered name; sorting and grouping share the same basis.
  const displayName = (record: WebRemoteControlRelayV2Device) =>
    record.meta.name?.trim() || knownDevices.get(record.device_mid)?.name || "";
  const displayPlatform = (record: WebRemoteControlRelayV2Device) =>
    record.meta.platform?.trim() || knownDevices.get(record.device_mid)?.platform || "";
  const sorted = records.toSorted((a, b) => {
    const aName = displayName(a);
    const bName = displayName(b);
    return (
      Number(b.online) - Number(a.online) ||
      Number(!aName) - Number(!bName) ||
      collator.compare(aName, bName) ||
      collator.compare(a.device_mid, b.device_mid) ||
      collator.compare(a.device_sid, b.device_sid)
    );
  });
  const groups = new Map<string, WebRemoteControlDeviceGroup>();
  for (const record of sorted) {
    let group = groups.get(record.device_mid);
    if (!group) {
      group = {
        deviceMid: record.device_mid,
        name: displayName(record) || undefined,
        onlineConnections: [],
      };
      groups.set(record.device_mid, group);
    }
    // online records sort first; the platform comes from the first record that provides one; missing fields are not written, keeping the old projection shape.
    if (!group.platform) {
      const platform = displayPlatform(record);
      if (platform) group.platform = platform;
    }
    // historical offline registrations no longer produce device rows; online SIDs must not be deduplicated into an arbitrarily chosen connection target.
    if (record.online) group.onlineConnections.push(record);
  }
  return [...groups.values()];
}
