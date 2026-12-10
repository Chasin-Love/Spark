/**
 * Cafe mode credential wipe. On start we remember the NAMES of the credentials already on this device.
 * At the end we remove only the credentials whose names are not in that list (created during Cafe mode).
 * Values are never read. Files, projects and settings are never touched. The baseline lives in the
 * credential store itself, so it stays on this device only.
 */
export const CAFE_BASELINE_KEY = "cafe:baseline";

export interface CafeCredentialPort {
  load(key: string): Promise<string | null>;
  save(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  listKeyNames?(): Promise<string[]>;
  deleteKeys?(keys: string[]): Promise<number>;
}

export function keysToWipe(baseline: readonly string[], current: readonly string[]): string[] {
  const known = new Set(baseline);
  return current.filter((key) => key !== CAFE_BASELINE_KEY && !known.has(key));
}

/** Returns false when this device cannot list credentials (nothing recorded, nothing will be wiped). */
export async function recordCafeBaseline(port: CafeCredentialPort): Promise<boolean> {
  if (!port.listKeyNames) return false;
  const names = (await port.listKeyNames()).filter((key) => key !== CAFE_BASELINE_KEY);
  await port.save(CAFE_BASELINE_KEY, JSON.stringify(names));
  return true;
}

export type CafeWipeResult =
  | { status: "wiped"; removed: number; failed: number }
  | { status: "no-baseline" }
  | { status: "unsupported" };

function parseBaseline(raw: string | null): string[] | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((item) => typeof item === "string")
      ? (parsed as string[])
      : null;
  } catch {
    return null;
  }
}

export async function wipeCafeCredentials(port: CafeCredentialPort): Promise<CafeWipeResult> {
  if (!port.listKeyNames || !port.deleteKeys) return { status: "unsupported" };
  const baseline = parseBaseline(await port.load(CAFE_BASELINE_KEY));
  if (baseline === null) return { status: "no-baseline" };
  const targets = keysToWipe(baseline, await port.listKeyNames());
  let removed = 0;
  let failed = 0;
  if (targets.length > 0) {
    try {
      removed = await port.deleteKeys(targets);
      failed = targets.length - removed;
    } catch {
      failed = targets.length;
    }
  }
  if (failed === 0) {
    await port.delete(CAFE_BASELINE_KEY);
  }
  return { status: "wiped", removed, failed };
}
