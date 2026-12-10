import type { WebRemoteControlFailure, WebRemoteControlFailureReason } from "@spark/shared";

export type WebRemoteControlScreenLocale = "zh-CN" | "en-US";

export interface WebRemoteControlScreenCopy {
  tone: "danger" | "warning" | "neutral";
  badge: string;
  title: string;
  description: string;
  detailLabel: string;
  nextStepsTitle: string;
  nextSteps: string[];
  action: string;
}

const WEB_REMOTE_CONTROL_SCREEN_COPY = {
  "zh-CN": {
    "device-not-owned": {
      tone: "warning",
      badge: "Account mismatch",
      title: "This device does not belong to this account",
      description: "Sign in with the same account as the computer.",
      detailLabel: "Failure detail",
      nextStepsTitle: "Next steps",
      nextSteps: ["Check which account is signed in on the computer.", "Switch to the same account and reconnect."],
      action: "Try Again",
    },
    "session-not-found": {
      tone: "warning",
      badge: "Link unavailable",
      title: "Access Link Expired",
      description: "This Web remote control link no longer exists, usually because desktop generated a new QR code.",
      detailLabel: "Relay detail",
      nextStepsTitle: "Next steps",
      nextSteps: ["Open Web remote control again on desktop.", "Scan the latest QR code."],
      action: "Reload",
    },
    "session-expired": {
      tone: "warning",
      badge: "Session ended",
      title: "Remote Control Ended",
      description: "This remote control session expired or was closed from desktop.",
      detailLabel: "Close reason",
      nextStepsTitle: "Next steps",
      nextSteps: ["Start Web remote control again on desktop.", "Open the workspace from a new link."],
      action: "Reload",
    },
    "session-conflict": {
      tone: "warning",
      badge: "Device takeover",
      title: "Taken Over By Another Device",
      description: "Another remote control device connected and replaced this phone. Only one mobile controller can stay active at a time.",
      detailLabel: "Relay detail",
      nextStepsTitle: "Next steps",
      nextSteps: ["Continue on the newer device.", "Scan the desktop QR code again to use this phone."],
      action: "Try Again",
    },
    "workspace-closed": {
      tone: "neutral",
      badge: "Workspace closed",
      title: "Workspace Closed",
      description: "The shared workspace was closed on desktop, so this phone can no longer access it.",
      detailLabel: "Desktop detail",
      nextStepsTitle: "Next steps",
      nextSteps: ["Reopen the target workspace on desktop.", "Start Web remote control again."],
      action: "Reload",
    },
    "desktop-disconnected": {
      tone: "danger",
      badge: "Desktop offline",
      title: "Desktop Offline",
      description: "The desktop side disconnected. This phone can no longer control the desktop workspace.",
      detailLabel: "Relay detail",
      nextStepsTitle: "What happened",
      nextSteps: ["Make sure the app is still running and online on desktop.", "Start Web remote control again from desktop."],
      action: "Try Again",
    },
    "invalid-mobile-connection": {
      tone: "warning",
      badge: "Invalid connection",
      title: "Mobile Connection Invalid",
      description: "The QR parameters are invalid. Scan the latest desktop QR code.",
      detailLabel: "Failure detail",
      nextStepsTitle: "Next steps",
      nextSteps: ["Do not reuse an old screenshot or copied link.", "Scan the latest desktop QR code."],
      action: "Try Again",
    },
    "desktop-bootstrap-timeout": {
      tone: "warning",
      badge: "Timed out",
      title: "Desktop Timed Out",
      description: "This phone reached the relay, but desktop did not return workspace data in time.",
      detailLabel: "Timeout detail",
      nextStepsTitle: "Next steps",
      nextSteps: ["Check that desktop is not asleep or waiting for confirmation.", "Keep both devices online and retry."],
      action: "Retry",
    },
    "connection-recovery-timeout": {
      tone: "warning",
      badge: "Recovery timed out",
      title: "Connection Recovery Timed Out",
      description: "This phone did not recover its remote control connection in time, so the current page cannot keep syncing yet.",
      detailLabel: "Recovery detail",
      nextStepsTitle: "Next steps",
      nextSteps: [
        "Keep the phone network available and retry.",
        "If it still cannot recover, start Web remote control again from desktop.",
      ],
      action: "Retry",
    },
    "relay-unavailable": {
      tone: "danger",
      badge: "Relay unavailable",
      title: "Relay Unavailable",
      description: "This phone cannot maintain a connection to the Web remote control relay.",
      detailLabel: "Connection detail",
      nextStepsTitle: "Next steps",
      nextSteps: ["Check the phone network.", "Refresh later if desktop is still online."],
      action: "Retry",
    },
    "unsupported-action": {
      tone: "neutral",
      badge: "Unsupported",
      title: "Action Not Supported",
      description: "Web remote control can only access workspaces already open on desktop.",
      detailLabel: "Limitation",
      nextStepsTitle: "Next steps",
      nextSteps: ["Open the target workspace on desktop first.", "Select it from this phone afterward."],
      action: "Reload",
    },
    "unexpected-error": {
      tone: "danger",
      badge: "Unexpected error",
      title: "Web Remote Control Failed",
      description: "An unexpected error occurred while opening Web remote control.",
      detailLabel: "Error detail",
      nextStepsTitle: "Next steps",
      nextSteps: ["Refresh this page once.", "If it still fails, generate a new QR code on desktop."],
      action: "Retry",
    },
  },
  "en-US": {
    "device-not-owned": {
      tone: "warning",
      badge: "Account mismatch",
      title: "This device does not belong to this account",
      description: "Sign in with the same account as the computer.",
      detailLabel: "Failure detail",
      nextStepsTitle: "Next steps",
      nextSteps: [
        "Check which account is signed in on the computer.",
        "Switch to the same account and reconnect.",
      ],
      action: "Try Again",
    },
    "session-not-found": {
      tone: "warning",
      badge: "Link unavailable",
      title: "Access Link Expired",
      description:
        "This Web remote control link no longer exists, usually because desktop generated a new QR code.",
      detailLabel: "Relay detail",
      nextStepsTitle: "Next steps",
      nextSteps: ["Open Web remote control again on desktop.", "Scan the latest QR code."],
      action: "Reload",
    },
    "session-expired": {
      tone: "warning",
      badge: "Session ended",
      title: "Remote Control Ended",
      description: "This remote control session expired or was closed from desktop.",
      detailLabel: "Close reason",
      nextStepsTitle: "Next steps",
      nextSteps: [
        "Start Web remote control again on desktop.",
        "Open the workspace from a new link.",
      ],
      action: "Reload",
    },
    "session-conflict": {
      tone: "warning",
      badge: "Device takeover",
      title: "Taken Over By Another Device",
      description:
        "Another remote control device connected and replaced this phone. Only one mobile controller can stay active at a time.",
      detailLabel: "Relay detail",
      nextStepsTitle: "Next steps",
      nextSteps: [
        "Continue on the newer device.",
        "Scan the desktop QR code again to use this phone.",
      ],
      action: "Try Again",
    },
    "workspace-closed": {
      tone: "neutral",
      badge: "Workspace closed",
      title: "Workspace Closed",
      description:
        "The shared workspace was closed on desktop, so this phone can no longer access it.",
      detailLabel: "Desktop detail",
      nextStepsTitle: "Next steps",
      nextSteps: ["Reopen the target workspace on desktop.", "Start Web remote control again."],
      action: "Reload",
    },
    "desktop-disconnected": {
      tone: "danger",
      badge: "Desktop offline",
      title: "Desktop Offline",
      description:
        "The desktop side disconnected. This phone can no longer control the desktop workspace.",
      detailLabel: "Relay detail",
      nextStepsTitle: "What happened",
      nextSteps: [
        "Make sure the app is still running and online on desktop.",
        "Start Web remote control again from desktop.",
      ],
      action: "Try Again",
    },
    "invalid-mobile-connection": {
      tone: "warning",
      badge: "Invalid connection",
      title: "Mobile Connection Invalid",
      description: "The QR parameters are invalid. Scan the latest desktop QR code.",
      detailLabel: "Failure detail",
      nextStepsTitle: "Next steps",
      nextSteps: [
        "Do not reuse an old screenshot or copied link.",
        "Scan the latest desktop QR code.",
      ],
      action: "Try Again",
    },
    "desktop-bootstrap-timeout": {
      tone: "warning",
      badge: "Timed out",
      title: "Desktop Timed Out",
      description:
        "This phone reached the relay, but desktop did not return workspace data in time.",
      detailLabel: "Timeout detail",
      nextStepsTitle: "Next steps",
      nextSteps: [
        "Check that desktop is not asleep or waiting for confirmation.",
        "Keep both devices online and retry.",
      ],
      action: "Retry",
    },
    "connection-recovery-timeout": {
      tone: "warning",
      badge: "Recovery timed out",
      title: "Connection Recovery Timed Out",
      description:
        "This phone did not recover its remote control connection in time, so the current page cannot keep syncing yet.",
      detailLabel: "Recovery detail",
      nextStepsTitle: "Next steps",
      nextSteps: [
        "Keep the phone network available and retry.",
        "If it still cannot recover, start Web remote control again from desktop.",
      ],
      action: "Retry",
    },
    "relay-unavailable": {
      tone: "danger",
      badge: "Relay unavailable",
      title: "Relay Unavailable",
      description: "This phone cannot maintain a connection to the Web remote control relay.",
      detailLabel: "Connection detail",
      nextStepsTitle: "Next steps",
      nextSteps: ["Check the phone network.", "Refresh later if desktop is still online."],
      action: "Retry",
    },
    "unsupported-action": {
      tone: "neutral",
      badge: "Unsupported",
      title: "Action Not Supported",
      description: "Web remote control can only access workspaces already open on desktop.",
      detailLabel: "Limitation",
      nextStepsTitle: "Next steps",
      nextSteps: [
        "Open the target workspace on desktop first.",
        "Select it from this phone afterward.",
      ],
      action: "Reload",
    },
    "unexpected-error": {
      tone: "danger",
      badge: "Unexpected error",
      title: "Web Remote Control Failed",
      description: "An unexpected error occurred while opening Web remote control.",
      detailLabel: "Error detail",
      nextStepsTitle: "Next steps",
      nextSteps: [
        "Refresh this page once.",
        "If it still fails, generate a new QR code on desktop.",
      ],
      action: "Retry",
    },
  },
} satisfies Record<
  WebRemoteControlScreenLocale,
  Record<Exclude<WebRemoteControlFailureReason, "auth-required">, WebRemoteControlScreenCopy>
>;

export function resolveWebRemoteControlScreenLocale(
  language: string,
): WebRemoteControlScreenLocale {
  return language.toLowerCase().startsWith("zh") ? "zh-CN" : "en-US";
}

export function resolveWebRemoteControlScreenCopy(
  failure: WebRemoteControlFailure,
  locale: WebRemoteControlScreenLocale,
): WebRemoteControlScreenCopy {
  // auth-required is handled by the entry navigating back to login; this is only a defensive fallback for non-entry callers.
  const reason = failure.reason === "auth-required" ? "relay-unavailable" : failure.reason;
  return WEB_REMOTE_CONTROL_SCREEN_COPY[locale][reason];
}
