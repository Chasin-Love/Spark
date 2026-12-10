import {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { createUuid } from "@spark/shared";
import { getAppConfigDir } from "@spark/services/node";

export interface EnsureDesktopDeviceMidSyncOptions {
  /** The directory holding the state file, default getAppConfigDir() (i.e. ~/.spark/v2). Test injection only */
  configDir?: string;
  /** UUID generator, default createUuid. Test injection only */
  createId?: () => string;
}

/**
 * Synchronously ensure the device identity file (on-disk filename still telemetry-state.json, shared with the CLI / remote server) contains deviceMid, and return it.
 *
 * Shares the `deviceMid` field of the same file with data-warehouse reporting (telemetryCore), so the ARMS and data-warehouse
 * device_mid values unify into one persisted UUID. The ARMS side needs the value synchronously before window creation (injected via preload
 * `--device-id=`), so this uses node:fs synchronous reads and writes.
 *
 * Race avoidance:
 * - When a valid deviceMid already exists, return it directly and never write to disk (zero writes for existing users / second launches).
 * - Write only when missing, and after reading the "full state" only patch in deviceMid before writing back, avoiding clobbering fields telemetryCore wrote,
 *   such as lastDailyActiveDate / dailyActiveInFlight.
 * - Atomic write (temp file + renameSync), so concurrent readers never see half-written JSON.
 *
 * No fs / JSON exception ever throws: a failed write still returns the in-memory UUID, with another attempt to persist on next launch,
 * guaranteeing deviceMid always has a value at the moment of window creation.
 */
export function ensureDesktopDeviceMidSync(
  options?: EnsureDesktopDeviceMidSyncOptions,
): string {
  const createId = options?.createId ?? createUuid;
  try {
    const configDir = options?.configDir ?? getAppConfigDir();
    const stateFile = join(configDir, "telemetry-state.json");

    const state = readTelemetryStateSync(stateFile);
    if (typeof state.deviceMid === "string" && state.deviceMid) {
      return state.deviceMid;
    }

    const deviceMid = createId();
    state.deviceMid = deviceMid;
    writeTelemetryStateSync(stateFile, state);
    return deviceMid;
  } catch {
    // fs / JSON exception fallback: guarantee a return value, window creation never blocks
    return createId();
  }
}

function readTelemetryStateSync(stateFile: string): Record<string, unknown> {
  try {
    const raw = readFileSync(stateFile, "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function writeTelemetryStateSync(
  stateFile: string,
  state: Record<string, unknown>,
): void {
  const dir = dirname(stateFile);
  mkdirSync(dir, { recursive: true });
  const tempFile = `${stateFile}.${process.pid}.tmp`;
  writeFileSync(tempFile, JSON.stringify(state, null, 2), "utf-8");
  renameSync(tempFile, stateFile);
}
