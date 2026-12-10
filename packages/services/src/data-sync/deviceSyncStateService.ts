import { readFile } from "node:fs/promises";
import type { DeviceSyncResult, DeviceSyncState } from "@spark/shared";
import { updateJsonObjectFile } from "#src/fs/atomicFileUtils.js";
import type { IDeviceSyncStateService } from "./contract.js";

const STATE_FILE_VERSION = 1;
const RESULTS = new Set<DeviceSyncResult>(["success", "partial", "failed"]);

function parseStates(value: unknown): Record<string, DeviceSyncState> {
  const devices =
    value && typeof value === "object" ? (value as Record<string, unknown>).devices : undefined;
  if (!devices || typeof devices !== "object") return {};
  const states: Record<string, DeviceSyncState> = {};
  for (const [sourceServerId, raw] of Object.entries(devices as Record<string, unknown>)) {
    const state = raw as Partial<DeviceSyncState> | null;
    if (
      state &&
      typeof state.lastSyncAt === "number" &&
      RESULTS.has(state.lastResult as DeviceSyncResult)
    ) {
      states[sourceServerId] = { lastSyncAt: state.lastSyncAt, lastResult: state.lastResult! };
    }
  }
  return states;
}

/**
 * Device sync state: a small file on this machine's Host, recording the time and result of the last push by sourceServerId.
 * It is the only data source for the "last sync" of a device row; it does not write setting.json, does not change the Source device record, and is not synced to the remote.
 * Writes are serialized within the same Host; each of multiple window Hosts does "re-read before write + atomic replace", with no cross-process lock.
 */
export function createDeviceSyncStateService(options: {
  filePath: string;
  now?: () => number;
}): IDeviceSyncStateService {
  const now = options.now ?? Date.now;
  let writeQueue: Promise<unknown> = Promise.resolve();

  return {
    async getDeviceSyncStates() {
      try {
        return parseStates(JSON.parse(await readFile(options.filePath, "utf-8")));
      } catch {
        // Read-only display: when the file is missing or corrupted, display as "not synced yet".
        return {};
      }
    },

    async recordDeviceSyncResult(params) {
      const state: DeviceSyncState = { lastSyncAt: now(), lastResult: params.result };
      const run = () =>
        updateJsonObjectFile(options.filePath, (current) => ({
          version: STATE_FILE_VERSION,
          devices: { ...parseStates(current), [params.sourceServerId]: state },
        }));
      const queued = writeQueue.then(run, run);
      writeQueue = queued.catch(() => undefined);
      await queued;
      return state;
    },
  };
}
