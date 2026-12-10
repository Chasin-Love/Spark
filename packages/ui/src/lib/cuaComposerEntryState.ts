/**
 * The state derivation of the CUA composer's resident entry button (a zero-dependency pure function).
 *
 * Why a pure function: the state combination is the cartesian product of "platform × hide switch × plugin state × permission state × session busy",
 * and inside a component or hook it could only be tested by building store mocks, never fully covered. Here no React is imported and no store is read;
 * all inputs are injected by the caller (useCuaComposerEntry).
 */
import { isCuaPermissionStatusAvailable, type CuaPermissionStatusResult } from "@spark/services";
import { isCuaPermissionTccGranted } from "@/lib/cuaPermissionStatusStore.js";
import type { StatusDotTone } from "@/settings/StatusDot.js";

/**
 * 4 UI states exposed externally; the finer internal states are for logs only and not exposed to the user directly.
 *
 * There is no "disabled" (plugin not enabled) state: after computer control became off by default, not-enabled
 * is no longer rendered as a gray-dot recruitment button but not rendered at all (see isEntryVisible's plugin gate), so that state is unreachable.
 */
export type CuaComposerEntryUiState =
  | "starting"
  /** Lazy start: the Helper is not running (normally idle, started automatically on first use) - a neutral gray dot, not an error. */
  | "idle"
  | "permission-required"
  | "ready"
  | "error";

export interface CuaComposerEntryInputs {
  /** macOS local desktop with the CUA onboarding capability (double-judged by UA + preload capability). */
  macLocalDesktop: boolean;
  /** Windows local desktop. */
  windowsLocalDesktop: boolean;
  /** The settings page's "show the computer-control button in the composer" is turned off (the internal hidden state). */
  hiddenBySettings: boolean;
  /** Whether cuaPermissionService exists; false on a remote host. */
  permissionServiceAvailable: boolean;
  /** The forge-cua plugin's enabled state. */
  pluginEnabled: boolean;
  /** The forge-cua plugin is mid-toggle. */
  pluginToggling: boolean;
  /** The most recent forge-cua plugin operation failed. */
  pluginError: boolean;
  /** Helper permission state. The entry does not query permissions, so it is always null (the idle neutral state); real values are read only on the settings page. */
  permissionStatus: CuaPermissionStatusResult | null;
  /** A turn of any task in the current workspace is running. */
  sessionBusy: boolean;
}

export type CuaComposerEntryView =
  | { visible: false }
  | {
      visible: true;
      uiState: CuaComposerEntryUiState;
      tone: StatusDotTone;
      spinning: boolean;
      tooltipMessageId: string;
      /**
       * open-settings = jump to the settings page's computerUse section; none = hover tooltip only.
       * Every visible state is open-settings; only a session-busy override makes it none (see the comment at the end of the resolve function).
       */
      clickAction: "open-settings" | "none";
      /** The session-busy override: grayed out and unresponsive to clicks. Does not change uiState or tone. */
      interactionDisabled: boolean;
    };

const TOOLTIP_MESSAGE_ID: Record<CuaComposerEntryUiState, string> = {
  idle: "chat.toolbar.computerUse.tooltip.idle",
  starting: "chat.toolbar.computerUse.tooltip.starting",
  "permission-required": "chat.toolbar.computerUse.tooltip.permissionRequired",
  ready: "chat.toolbar.computerUse.tooltip.ready",
  error: "chat.toolbar.computerUse.tooltip.error",
};

const BUSY_TOOLTIP_MESSAGE_ID = "chat.toolbar.computerUse.tooltip.sessionBusy";

/**
 * The four-layer visibility gate. Any layer failing → no DOM is rendered, instead of rendering a disabled button:
 * leaving a gray button in unusable scenarios would mislead users into thinking "install it and it works".
 */
function isEntryVisible(inputs: CuaComposerEntryInputs): boolean {
  // The platform gate: remote workspace / linux local / plain Web / phone remote control all fail it.
  if (!inputs.macLocalDesktop && !inputs.windowsLocalDesktop) return false;
  // The settings gate: once the user hides it explicitly it is no longer rendered, and it does not self-heal across restarts or version updates.
  if (inputs.hiddenBySettings) return false;
  // The service gate: on mac all state comes from the Helper; without the service the button can reflect no truth.
  // Windows has no TCC and reads no Helper permissions, so it is not bound by this gate.
  if (inputs.macLocalDesktop && !inputs.permissionServiceAvailable) return false;
  // When the computer-control plugin is not enabled the entry is not shown, so that after a default-off or a user
  // turning it off, the composer does not keep a resident gray promotional button that makes the off state hard to recognize.
  // The exception is mid-toggle: while toggling, pluginEnabled is still the old pre-toggle value, and blocking that too would make the "turning on"
  // spinner vanish into a gap, leaving the user with no progress at all when switching back from the settings page to the conversation.
  if (!inputs.pluginEnabled && !inputs.pluginToggling) return false;
  return true;
}

/**
 * The internal-state judgment, short-circuiting top-down (priority fixed from high to low).
 *
 * Precondition: the caller has passed isEntryVisible, so pluginEnabled || pluginToggling necessarily holds here.
 * "Plugin not enabled" is no longer a UI state but a no-render, so this function has no corresponding branch.
 */
function resolveUiState(inputs: CuaComposerEntryInputs): CuaComposerEntryUiState {
  // toggling has the highest priority: the intermediate state of a toggle must not be overwritten by old enabled/permission values.
  // It also covers "not enabled + toggling", the only not-enabled combination that can pass the plugin gate.
  if (inputs.pluginToggling) return "starting";
  if (inputs.pluginError) return "error";

  // Windows has no TCC: plugin enabled means ready, and it takes no part in permission judgment.
  if (!inputs.macLocalDesktop) return "ready";

  // The lazy-start entry carries no state display, and permissionStatus is always null:
  // there is no "cold-start query in flight" intermediate state (a query starts the Helper on demand, and querying at mount equals
  // starting the Helper as soon as the app opens). null folds into the idle neutral state; real values are read only on the settings page (which queries when opened).
  if (inputs.permissionStatus === null) return "idle";

  // Helper unhealthy (no accessibility field in the status) → the error state, corresponding to "Helper failed to start".
  if (!isCuaPermissionStatusAvailable(inputs.permissionStatus)) {
    // An unavailable carrying the idle flag is the Helper's normal reply after an idle self-exit (300s without access),
    // not an error. Only a definite failure (no idle flag) reports error.
    if ((inputs.permissionStatus as { idle?: true }).idle === true) return "idle";
    return "error";
  }

  // Whether permissions are usable needs a real test, but the resident entry can only do a read-only refresh: an active screenshot probe must be an explicit
  // user intent (upstream shouldRunCuaScreenCaptureProbe requires includeFunctionalProbes),
  // and a background refresh always gets screenCaptureProbeOk = false. Judging readiness by it would leave an already-authorized user forever
  // stuck at the "missing macOS permission" yellow dot. Here it uses the same TCC criterion as the settings page's permission rows; when truly unusable the tool
  // returns an ordinary error, the model recovers by the original cause, and the Renderer never triggers permission guidance on its own.
  return isCuaPermissionTccGranted(inputs.permissionStatus) ? "ready" : "permission-required";
}

export function resolveCuaComposerEntryView(inputs: CuaComposerEntryInputs): CuaComposerEntryView {
  if (!isEntryVisible(inputs)) return { visible: false };

  const uiState = resolveUiState(inputs);
  // session-busy is an interactivity override: toggling the plugin changes the tool set of every conversation in that workspace and
  // invalidates the prompt cache, which costs the most mid-run. It changes neither uiState nor tone, and recovers automatically once all turns end.
  // Simplification (user decision): the composer entry no longer carries a state color dot — always clickable, always into the settings page;
  // the state display duty belongs entirely to the settings page (opening it starts the Helper on demand and reads real values). sessionBusy no longer disables the click.
  const interactionDisabled = false;

  return {
    visible: true,
    uiState,
    tone: "subtle",
    spinning: uiState === "starting",
    tooltipMessageId: interactionDisabled ? BUSY_TOOLTIP_MESSAGE_ID : TOOLTIP_MESSAGE_ID[uiState],
    // In the past only "not enabled" and
    // permission-required were clickable; ready / starting / error were pure status lights.
    // In production, after the user finished the authorization and the button turned green, clicking it did nothing at all,
    // which read as broken; while the settings page's computerUse section has something actionable in every state — the plugin toggle, the permission rows,
    // the error details are all there. So the clickable-state whitelist is dropped: visible means jumpable, and only the session-busy override is unresponsive
    // (by then the button is already grayed out and shows a "conversation in progress" tooltip, and allowing a jump would contradict the visuals).
    clickAction: interactionDisabled ? "none" : "open-settings",
    interactionDisabled,
  };
}
