/**
 * v142 (Spark): private update check. Check only, nothing is downloaded or installed here.
 *
 * Rules (the owner's, 6:18 PM Dec 6 2026):
 * - the only server asked is api.github.com, for the latest release of his own private repo;
 * - at most one check per 24 hours, on app start;
 * - a Settings switch turns it off (the caller passes `enabled`);
 * - nothing is downloaded without his click (this module never downloads);
 * - no vendor server, no telemetry, the token never appears in a result or a log line.
 *
 * Why not the vendor updater (autoUpdater.ts): it verifies the Windows signature of the installer
 * (verifyUpdateCodeSignature) and talks to the vendor manifest service. Spark's Setup.exe is unsigned,
 * and the vendor path stays switched off.
 */

export const PRIVATE_UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

const REPO_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/u;
const DELIVERY_ID_PATTERN = /^v(\d{1,6})$/u;
const API_ORIGIN = "https://api.github.com";

export type PrivateReleaseAsset = { name: string; size: number; url: string };

export type PrivateUpdateResult =
  | { kind: "up-to-date"; latestId: string }
  | {
      kind: "available";
      latestId: string;
      releaseUrl: string;
      installer: PrivateReleaseAsset | undefined;
      checksum: PrivateReleaseAsset | undefined;
    }
  | { kind: "error"; reason: string };

export type PrivateUpdateFetchLike = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export function compareDeliveryIds(a: string, b: string): -1 | 0 | 1 | null {
  const ma = DELIVERY_ID_PATTERN.exec(a);
  const mb = DELIVERY_ID_PATTERN.exec(b);
  if (!ma || !mb) return null;
  const na = Number(ma[1]);
  const nb = Number(mb[1]);
  return na === nb ? 0 : na > nb ? 1 : -1;
}

export function shouldRunPrivateUpdateCheck(input: {
  enabled: boolean;
  lastCheckMs: number | undefined;
  nowMs: number;
  hasToken: boolean;
}): boolean {
  if (!input.enabled || !input.hasToken) return false;
  if (input.lastCheckMs === undefined) return true;
  // A clock that moved backwards must not block the check forever.
  if (input.lastCheckMs > input.nowMs) return true;
  return input.nowMs - input.lastCheckMs >= PRIVATE_UPDATE_CHECK_INTERVAL_MS;
}

function pickAsset(assets: unknown, pattern: RegExp): PrivateReleaseAsset | undefined {
  if (!Array.isArray(assets)) return undefined;
  for (const raw of assets) {
    if (!raw || typeof raw !== "object") continue;
    const a = raw as Record<string, unknown>;
    if (typeof a.name !== "string" || typeof a.url !== "string") continue;
    if (!pattern.test(a.name)) continue;
    if (!a.url.startsWith(`${API_ORIGIN}/`)) continue;
    return { name: a.name, size: typeof a.size === "number" ? a.size : 0, url: a.url };
  }
  return undefined;
}

export async function checkPrivateRelease(input: {
  fetchImpl: PrivateUpdateFetchLike;
  repo: string;
  token: string;
  currentId: string;
}): Promise<PrivateUpdateResult> {
  if (!REPO_PATTERN.test(input.repo)) return { kind: "error", reason: "update repo name is not owner/name" };
  if (!input.token) return { kind: "error", reason: "no update token" };
  try {
    const response = await input.fetchImpl(`${API_ORIGIN}/repos/${input.repo}/releases/latest`, {
      headers: {
        Authorization: `Bearer ${input.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!response.ok) return { kind: "error", reason: `update server answered ${response.status}` };
    const body = (await response.json()) as Record<string, unknown> | null;
    const tag = typeof body?.tag_name === "string" ? body.tag_name : "";
    const order = compareDeliveryIds(tag, input.currentId);
    if (order === null) return { kind: "error", reason: "latest release tag is not a delivery id" };
    if (order <= 0) return { kind: "up-to-date", latestId: tag };
    const releaseUrl = typeof body?.html_url === "string" ? body.html_url : "";
    return {
      kind: "available",
      latestId: tag,
      releaseUrl,
      installer: pickAsset(body?.assets, /^Spark-Setup-.*\.exe$/u),
      checksum: pickAsset(body?.assets, /\.sha256\.txt$/u),
    };
  } catch {
    // The error text can carry request details; keep only a fixed reason.
    return { kind: "error", reason: "update check failed (offline or blocked)" };
  }
}
