import {
  redactTelemetryText,
  type ArmsCustomEventPayload,
  type IPlatformService,
} from "@spark/shared";
import { logger } from "@/logger.js";

/** The ARMS custom event name: a render-layer exception caught by a React error boundary. */
export const REACT_ERROR_ARMS_EVENT_NAME = "perf_react_error";
/** The ARMS business group. */
export const REACT_ERROR_ARMS_GROUP = "react_error";

/**
 * The truncation cap of stack / componentStack.
 * Reason: a React component stack and an error stack can be very long, and an over-long single ARMS field gets truncated/rejected;
 * actively truncating to the cap guarantees the key head (the most recent throwing component) always makes it up.
 */
export const REACT_ERROR_STACK_MAX_LEN = 4000;

type ArmsReporter = Pick<IPlatformService, "reportArmsCustomEvent">;

let armsReporter: ArmsReporter | null = null;

/**
 * Injects the ARMS reporter.
 *
 * Note: it must be injected before createRoot at the renderer entry, and must not depend on Root's effect.
 * The root-level AppErrorBoundary's job is exactly to catch Root's own render crash — if the reporter were injected
 * through a Root effect, a first-frame Root crash would mean the effect never ran and the root error would still be lost.
 */
export function setReactErrorArmsReporter(reporter: ArmsReporter | null): void {
  armsReporter = reporter;
}

export function clearReactErrorArmsReporterForTest(): void {
  armsReporter = null;
}

/**
 * The reported copy must be redacted first: on desktop, the render-layer stack and componentStack carry `file:///Users/<username>/...`
 * paths, and error.message may also carry workspace paths or user content. It shares `redactTelemetryText` with ARMS'
 * automatically collected exception events; the local log and the fallback recovery keep using the original values. The 4000 truncation cap is kept,
 * so the most recent throwing component always makes it up.
 */
function redactStack(value: string): string {
  return redactTelemetryText(value, { maxLength: REACT_ERROR_STACK_MAX_LEN });
}

function buildReactErrorArmsPayload(params: {
  error: Error;
  componentStack: string;
  scope?: string;
}): ArmsCustomEventPayload {
  const errorStack = params.error.stack ? redactStack(params.error.stack) : undefined;
  const componentStack = params.componentStack ? redactStack(params.componentStack) : undefined;
  return {
    name: REACT_ERROR_ARMS_EVENT_NAME,
    group: REACT_ERROR_ARMS_GROUP,
    value: 1,
    properties: {
      error_name: params.error.name,
      error_message: redactTelemetryText(params.error.message),
      error_stack: errorStack || undefined,
      component_stack: componentStack || undefined,
      // The root-level boundary has no scope and is uniformly recorded as app; scoped boundaries use their own scopes to tell sidebar/chat/settings and the like apart.
      boundary_scope: params.scope ?? "app",
    },
  };
}

/**
 * Reports exceptions caught by React error boundaries to ARMS RUM.
 *
 * Background: a React error boundary intercepts a subtree render exception and stops it from bubbling to window.onerror,
 * and the Browser RUM SDK collects automatically via window.onerror / unhandledrejection,
 * so boundary-caught errors are completely invisible to RUM by default and visible only in the local log. Here they are forwarded onto
 * the same ARMS custom-event trunk as perf_crash, closing this blind spot.
 */
export function reportReactErrorToArms(params: {
  error: Error;
  componentStack: string;
  scope?: string;
}): void {
  if (!armsReporter) {
    return;
  }

  try {
    const payload = buildReactErrorArmsPayload(params);
    void Promise.resolve(armsReporter.reportArmsCustomEvent(payload)).catch((error) => {
      // Reason: ARMS is an observability path, and the error boundary's fallback recovery flow must never break because a telemetry call failed.
      logger.warn("[react-error] ARMS custom event report failed", {
        scope: params.scope ?? "app",
        error: error instanceof Error ? error.message : String(error),
      });
    });
  } catch (error) {
    logger.warn("[react-error] ARMS custom event report error", {
      scope: params.scope ?? "app",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
