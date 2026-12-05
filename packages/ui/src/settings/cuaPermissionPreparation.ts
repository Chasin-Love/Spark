import type { CuaPermissionKind } from "@spark/shared";
import type { CuaPermissionStatus } from "@spark/services";

function isActionablePermissionState(state: CuaPermissionStatus["accessibility"]): boolean {
  return state === "denied" || state === "stale";
}

/**
 * After the Modal or a click entry re-queries, hand only the definite gaps in a fresh, usable TCC snapshot to one-click authorization.
 * Feature probe failure and unknown both enter only verify/retry, and must not be inferred backward as a missing system permission.
 */
export function requiredCuaPermissionsForFreshStatus(
  status: CuaPermissionStatus | null,
): CuaPermissionKind[] {
  if (!status) return [];
  const required: CuaPermissionKind[] = [];
  if (isActionablePermissionState(status.accessibility)) {
    required.push("accessibility");
  }
  if (isActionablePermissionState(status.screenRecording)) {
    required.push("screen_recording");
  }
  return required;
}
