import type { CuaAccessibilitySettingsResult } from "@spark/shared";

function normalizeToolName(value: string | null | undefined): string {
  return value?.trim().toLowerCase().replace(/_/g, "-") ?? "";
}

export function isSparkCuaToolName(value: string | null | undefined): boolean {
  const normalized = normalizeToolName(value);
  // The server key segment is computer-use. feat: mcp__computer-use__*;
  // main v3.5.3's plugin MCP naming convention adds a namespace for a plugin server:
  // mcp__plugin_zcode-cua_computer-use__* (after normalization the server segment is preceded by a single-hyphen cua-computer-use,
  // not a double hyphen). Both shapes contain the "computer-use" string — matched with includes for compatibility, otherwise main's namespace
  // prefix would make cua tool recognition fail and the ToolCallBlock degrade into fallback rendering. "computer-use" is specific enough
  // (only the cua server uses this key; android-emulator/browser-use and the like are never misjudged).
  return normalized === "computer-use" || normalized.includes("computer-use");
}

export function didReturnFromCuaPermissionSettings(
  result: CuaAccessibilitySettingsResult | null | undefined,
): boolean {
  // main sets true only after the whole staged pane group completes and Spark's app-level return is observed. A renderer focus
  // may come from a TCC native prompt, another window or an ordinary switch, and can no longer serve as the authorization-complete signal.
  return (
    result?.success === true &&
    result.returnedFromSettings === true &&
    typeof result.sessionId === "string" &&
    result.sessionId.length > 0
  );
}

export function shouldRestartHelperAfterCuaPermissionReturn(
  result: CuaAccessibilitySettingsResult | null | undefined,
): boolean {
  // restartHelperAfterReturn is an additive main ABI. An old main does not return that field and is still handled by the old single-window owner
  // logic; a new main returns false only for a duplicate join from the same renderer/host, and independent Helpers of different windows each recover on their own.
  return didReturnFromCuaPermissionSettings(result) && result?.restartHelperAfterReturn !== false;
}

export interface CuaPermissionReturnRecoveryState {
  /** Monotonically unique across open/workspace resets; a local epoch alone cannot serve as an async operation's identity. */
  generation: number;
  contextKey: string;
  epoch: number;
  pending: boolean;
  automaticAttempted: boolean;
}

export interface CuaPermissionReturnRecoveryClaim {
  readonly state: CuaPermissionReturnRecoveryState;
  readonly generation: number;
  readonly contextKey: string;
  readonly epoch: number;
}

let nextCuaPermissionRecoveryGeneration = 0;

export function createCuaPermissionReturnRecoveryState(
  contextKey = "",
): CuaPermissionReturnRecoveryState {
  nextCuaPermissionRecoveryGeneration += 1;
  return {
    generation: nextCuaPermissionRecoveryGeneration,
    contextKey,
    epoch: 0,
    pending: false,
    automaticAttempted: false,
  };
}

function recoveryClaim(state: CuaPermissionReturnRecoveryState): CuaPermissionReturnRecoveryClaim {
  return {
    state,
    generation: state.generation,
    contextKey: state.contextKey,
    epoch: state.epoch,
  };
}

export function markCuaPermissionOnboardingOpened(
  state: CuaPermissionReturnRecoveryState,
): CuaPermissionReturnRecoveryClaim {
  state.epoch += 1;
  state.pending = true;
  state.automaticAttempted = false;
  return recoveryClaim(state);
}

export function claimCuaPermissionReturnRecovery(
  state: CuaPermissionReturnRecoveryState,
): CuaPermissionReturnRecoveryClaim | null {
  // An ordinary focus, an intermediate focus of a native prompt, and a repeated focus of the same authorization action all have no side effects.
  if (!state.pending || state.automaticAttempted) return null;
  state.automaticAttempted = true;
  return recoveryClaim(state);
}

export function captureCuaPermissionReturnRecovery(
  state: CuaPermissionReturnRecoveryState,
): CuaPermissionReturnRecoveryClaim | null {
  return state.pending ? recoveryClaim(state) : null;
}

export function isCuaPermissionReturnRecoveryCurrent(
  current: CuaPermissionReturnRecoveryState,
  claim: CuaPermissionReturnRecoveryClaim,
): boolean {
  return (
    current === claim.state &&
    current.generation === claim.generation &&
    current.contextKey === claim.contextKey &&
    current.epoch === claim.epoch &&
    current.pending
  );
}

export function completeCuaPermissionReturnRecovery(
  claim: CuaPermissionReturnRecoveryClaim,
  restartSucceeded: boolean,
): void {
  // On a workspace/open switch the ref points to the new state and the local epoch restarts from 0. If an old restart completed by
  // `ref.current + epoch`, it would wrongly clear the same-numbered event of the new workspace. A claim is bound forever to the state/context at issue time;
  // its completion can only modify that old object, and a failure keeps the pending for a manual retry in the same context.
  const state = claim.state;
  if (
    restartSucceeded &&
    state.pending &&
    state.generation === claim.generation &&
    state.contextKey === claim.contextKey &&
    state.epoch === claim.epoch
  ) {
    state.pending = false;
  }
}
