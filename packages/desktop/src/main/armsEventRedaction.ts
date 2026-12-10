import { redactTelemetryText, redactTelemetryUrl } from "@spark/shared";

/**
 * Redaction of ARMS SDK auto-collected events before they leave this machine.
 *
 * The SDK collector decides which fields are collected, and their raw content may include user interface text (click), local paths and stacks
 * (exception), and full URLs (api / resource). `appARMSBootstrap.beforeReport` is the only place that can rewrite
 * the whole batch before reporting, so the rules are centralized here instead of spread across collector configs.
 *
 * Redaction only rewrites the reported
 * copy: network aggregation already ingested before this function, and local logs, error display, and crash archives keep using the original values.
 */

/** Message cap for exceptions: aligned with the 2000-character convention of console normalization in the dependency patch. */
const EXCEPTION_MESSAGE_MAX_LENGTH = 2_000;

/** Cap for stack / snapshots: guarantees the most recent throwing frames always get through without sending the entire body to ARMS. */
const EXCEPTION_STACK_MAX_LENGTH = 4_000;

/**
 * The Browser SDK's click name looks like `click on <type-><tag>: <first 20 chars of innerText>...`.
 * Keep only up to the tag; everything after `: ` is element text, which in Spark may be a conversation title, file name, or message body.
 */
const CLICK_NAME_PATTERN = /^(click on [a-z0-9-]+)(?::[\s\S]*)?$/iu;

/** A name that does not match the expected shape is not passed through as-is; it degrades to a fixed bucket, keeping the event countable but content-free. */
const CLICK_NAME_FALLBACK = "click";

function isClickEvent(event: Record<string, unknown>): boolean {
  return event.event_type === "click" || event.type === "click";
}

function isExceptionEvent(event: Record<string, unknown>): boolean {
  return event.event_type === "exception";
}

function isNativeDumpEvent(event: Record<string, unknown>): boolean {
  // The native dump is produced by the crash collector, and its binary_images / threads are already structured forensic data,
  // and filterAndEnrichNativeCrashEvents relies on binary_images to judge the product binary, so it must not be rewritten here.
  return event.type === "crash" && event.source === "crashReporter";
}

function isResourceEvent(event: Record<string, unknown>): boolean {
  const eventType = String(event.event_type ?? "").toLowerCase();
  return eventType === "api" || eventType === "resource" || eventType.includes("resource");
}

function redactTextField(event: Record<string, unknown>, key: string, maxLength: number): void {
  const value = event[key];
  if (typeof value !== "string" || !value) {
    return;
  }
  event[key] = redactTelemetryText(value, { maxLength });
}

function redactUrlField(event: Record<string, unknown>, key: string): void {
  const value = event[key];
  if (typeof value !== "string" || !value) {
    return;
  }
  event[key] = redactTelemetryUrl(value);
}

function redactClickEvent(event: Record<string, unknown>): void {
  const name = event.name;
  event.name =
    typeof name === "string"
      ? (CLICK_NAME_PATTERN.exec(name)?.[1] ?? CLICK_NAME_FALLBACK)
      : CLICK_NAME_FALLBACK;
  // snapshots' href / src may be local file paths, and id / className add no diagnostic value.
  delete event.snapshots;
}

function redactExceptionEvent(event: Record<string, unknown>): void {
  if (isNativeDumpEvent(event)) {
    return;
  }
  redactTextField(event, "message", EXCEPTION_MESSAGE_MAX_LENGTH);
  redactTextField(event, "stack", EXCEPTION_STACK_MAX_LENGTH);
  // Why: the jsError collector writes ErrorEvent.filename into file; scripts of the Windows install build live under
  // C:\Users\<username>\AppData\..., handled by the same rule as stack, with structured fields like line / column untouched.
  redactTextField(event, "file", EXCEPTION_MESSAGE_MAX_LENGTH);
  redactTextField(event, "snapshots", EXCEPTION_STACK_MAX_LENGTH);
}

function redactResourceEvent(event: Record<string, unknown>): void {
  redactUrlField(event, "url");
  redactUrlField(event, "name");
  redactTextField(event, "message", EXCEPTION_MESSAGE_MAX_LENGTH);
}

/**
 * Redact a whole batch of SDK auto-collected events in place, returning the same batch for chaining in `beforeReport`.
 *
 * Only the three auto-collected kinds click / exception / api-resource are handled; custom events (`perf_*` etc.) are redacted at their
 * own construction sites and are not rewritten a second time here, avoiding a field losing readability under two rule sets.
 */
export function redactArmsEventBatch(
  events: Array<Record<string, unknown>>,
): Array<Record<string, unknown>> {
  for (const event of events) {
    if (!event || typeof event !== "object") {
      continue;
    }
    if (isClickEvent(event)) {
      redactClickEvent(event);
      continue;
    }
    if (isExceptionEvent(event)) {
      redactExceptionEvent(event);
      continue;
    }
    if (isResourceEvent(event)) {
      redactResourceEvent(event);
    }
  }
  return events;
}
