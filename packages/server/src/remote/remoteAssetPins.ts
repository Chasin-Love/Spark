import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Own fingerprints for the remote helper download. The fingerprint listed in the download's manifest
 * is compared with one saved on THIS computer, so a swapped file on the download site is noticed.
 * Pin source, first match wins: env SPARK_REMOTE_ASSET_PINS_FILE (a json file you control),
 * then the remembered value from the first download. Warn only, never block.
 */
export type AssetPinCheck = "pinned-match" | "pinned-mismatch" | "first-seen" | "match" | "changed";

export function defaultAssetPinsPath(): string {
  return join(process.env["SPARK_DATA_BASE_DIR"] || homedir(), ".spark", "v2", "remote-asset-pins.json");
}

function readJson(file: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    const out: Record<string, string> = {};
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === "string") out[k] = v.toLowerCase();
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function checkAssetFingerprint(params: {
  componentId: string;
  version: string;
  sha256: string;
  rememberedFile?: string;
  ownPinsFile?: string;
}): AssetPinCheck {
  const sha = params.sha256.toLowerCase();
  const ownFile = params.ownPinsFile ?? process.env["SPARK_REMOTE_ASSET_PINS_FILE"];
  if (ownFile) {
    const own = readJson(ownFile);
    const pinned = own[`${params.componentId}@${params.version}`] ?? own[params.componentId];
    if (pinned !== undefined) return pinned === sha ? "pinned-match" : "pinned-mismatch";
  }
  const file = params.rememberedFile ?? defaultAssetPinsPath();
  const key = `${params.componentId}@${params.version}`;
  const store = readJson(file);
  const known = store[key];
  if (known === undefined) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ ...store, [key]: sha }, null, 2));
    } catch {
      // cannot save: carry on
    }
    return "first-seen";
  }
  return known === sha ? "match" : "changed";
}

export function describeAssetPinWarning(
  result: AssetPinCheck,
  componentId: string,
  version: string,
): string | null {
  if (result === "pinned-mismatch") {
    return `WARNING: the download fingerprint of ${componentId}@${version} does NOT match your own pinned fingerprint. The file on the download site may have been swapped. Continuing anyway (nothing is blocked).`;
  }
  if (result === "changed") {
    return `WARNING: the download fingerprint of ${componentId}@${version} is different from the one you got the first time. It may be a normal rebuild or a swapped file. Continuing anyway (nothing is blocked).`;
  }
  return null;
}
