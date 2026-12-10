/**
 * The local cache of the CUA permission status.
 *
 * Why it is needed: at cold start, `useCuaPermissionStatus`'s status is null, and the settings page's two permission rows
 * hide their detail buttons only when `=== "granted"`, so during the null period both rows render the "Open Accessibility /
 * Open Screen Recording" buttons, and once the first query (whose real result is already granted) returns the buttons all vanish and the row heights collapse:
 * the user watches one jitter every time they enter the settings page. The composer's resident entry is the same: cold start goes starting, then jumps to ready.
 *
 * The cache keeps the last real result until the next launch, as the first screen's optimistic initial value, so the common path (authorization state unchanged)
 * is final on first paint with no jumping.
 *
 * Boundary (important): the value cached here is **used only for rendering** and never takes part in any authorization decision.
 * - Display follows `settled` (anything displayable qualifies), so on a cache hit the settings page's "Open System Settings" button
 *   is **clickable immediately**, without waiting for the real result: a deliberate tradeoff, otherwise the button copy would jitter between
 *   "Verifying…" and the final state. Safety does not rest on that button's disabled state but on the click edge:
 *   `openPermissionSettings` re-runs `getStatus` and validates precisely with `requiredCuaPermissionsForFreshStatus`;
 *   a stale value can open no wrong system panel, only a toast plus a refresh.
 * - `fresh` still turns true only after a real result arrives, for decision-grade judgments.
 * - The real functional gate is in Helper/producer; a failure reaches the model as an ordinary MCP tool error,
 *   unrelated to this cache, and the Renderer never triggers permission side effects on its own.
 * So the cache's worst outcome is one extra moment of an unknown-correctness state on first paint, soon overwritten by the next event-driven query.
 */
import {
  isCuaPermissionStatusAvailable,
  type CuaPermissionState,
  type CuaPermissionStatus,
  type CuaPermissionStatusResult,
} from "@spark/services";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** TCC authorization is App (Helper bundle)-level, not workspace-level, hence one global key, not partitioned by workspace. */
export const CUA_PERMISSION_STATUS_CACHE_KEY = "spark-cua-permission-status";

/**
 * The cache's validity period. The authorization state may be changed in system settings while Spark is not running, and the older the cache the less trustworthy;
 * past the limit, rather fall back to the cold-start state (null) than render the first screen with a possibly revoked granted.
 */
export const CUA_PERMISSION_STATUS_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const PERMISSION_STATES: readonly CuaPermissionState[] = [
  "granted",
  "stale",
  "denied",
  "unknown",
];

interface CachedEnvelope {
  savedAt: number;
  status: CuaPermissionStatus;
}

function getBrowserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isPermissionState(value: unknown): value is CuaPermissionState {
  return PERMISSION_STATES.includes(value as CuaPermissionState);
}

/**
 * Full-field validation. The cache survives across versions, and once a field drifts (renamed/retyped), undefined could be fed into
 * a render branch, a problem harder to chase than the jitter; here it is rather judged invalid and falls back to null.
 */
function parseCachedStatus(value: unknown): CuaPermissionStatus | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.grantOwner !== "string" ||
    !isPermissionState(candidate.accessibility) ||
    !isPermissionState(candidate.screenRecording) ||
    typeof candidate.accessibilityProbeOk !== "boolean" ||
    typeof candidate.screenCaptureProbeOk !== "boolean"
  ) {
    return null;
  }
  if (
    candidate.grantOwnerDisplayName !== undefined &&
    typeof candidate.grantOwnerDisplayName !== "string"
  ) {
    return null;
  }

  const parsed: CuaPermissionStatus = {
    grantOwner: candidate.grantOwner,
    accessibility: candidate.accessibility,
    accessibilityProbeOk: candidate.accessibilityProbeOk,
    screenRecording: candidate.screenRecording,
    screenCaptureProbeOk: candidate.screenCaptureProbeOk,
  };
  if (typeof candidate.grantOwnerDisplayName === "string") {
    parsed.grantOwnerDisplayName = candidate.grantOwnerDisplayName;
  }
  return parsed;
}

export function readCachedCuaPermissionStatus(
  storage: StorageLike | null = getBrowserStorage(),
  now: number = Date.now(),
): CuaPermissionStatus | null {
  let raw: string | null;
  try {
    raw = storage?.getItem(CUA_PERMISSION_STATUS_CACHE_KEY) ?? null;
  } catch {
    // Privacy mode / storage disabled: equivalent to having no cache.
    return null;
  }
  if (!raw) return null;

  let envelope: unknown;
  try {
    envelope = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) return null;

  const { savedAt, status } = envelope as Partial<CachedEnvelope>;
  if (typeof savedAt !== "number" || !Number.isFinite(savedAt)) return null;
  // savedAt in the future = clock rolled back or tampered; freshness cannot be judged, so it is not trusted.
  const age = now - savedAt;
  if (age < 0 || age > CUA_PERMISSION_STATUS_CACHE_TTL_MS) return null;

  return parseCachedStatus(status);
}

export function persistCuaPermissionStatus(
  status: CuaPermissionStatusResult,
  storage: StorageLike | null = getBrowserStorage(),
  now: number = Date.now(),
): void {
  // unavailable means the Helper is not up / not macOS / not product mode: an environment state, not an authorization state.
  // Remembering it would only reproduce a wrong first screen on the next cold start, so it is not written (and an existing valid cache is not cleared either).
  if (!isCuaPermissionStatusAvailable(status)) return;

  const envelope: CachedEnvelope = { savedAt: now, status };
  try {
    storage?.setItem(CUA_PERMISSION_STATUS_CACHE_KEY, JSON.stringify(envelope));
  } catch {
    // Quota full / private mode: the cache is only a first-screen optimization, and failing to write does not affect function.
  }
}
