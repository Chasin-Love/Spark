import type { SparkError, SparkTaskMeta, TraceId } from "@spark/shared";
import { errorAttributionSchema, type ErrorAttribution } from "@spark/shared/forge-protocol-v4";
import { resolveRequestVerificationBusinessCode } from "@/lib/providerBusinessError.js";

export interface SparkUiError extends SparkError {
  attribution?: ErrorAttribution;
  detail?: string;
  underlyingErrorMessage?: string;
  underlyingErrorDetail?: string;
}

interface NormalizeSparkUiErrorOptions {
  fallbackCode?: string;
  fallbackMessage?: string;
  traceId?: TraceId;
  taskId?: string;
}

const GENERIC_SPARK_UI_ERROR_MESSAGES = new Set([
  "Internal error",
  "Turn execution failed",
  "Compact failed",
  "Rewind failed",
  "Spark session failed",
]);

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function tryParseJsonString(value: string): unknown | null {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return null;
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function readValueByPath(record: Record<string, unknown>, path: readonly string[]): unknown {
  let current: unknown = record;
  for (const segment of path) {
    if (!isObjectRecord(current)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

function collectMessageCandidatesFromRecord(record: Record<string, unknown>): string[] {
  const result: string[] = [];
  const push = (value: unknown) => {
    const normalized = normalizeString(value);
    if (!normalized || result.includes(normalized)) {
      return;
    }
    result.push(normalized);
  };

  const messagePaths: Array<readonly string[]> = [
    ["message"],
    ["detail"],
    ["data", "message"],
    ["data", "detail"],
    // Spark Agent often puts the readable reason in data.details (plural); previously only detail was recognized,
    // which made the UI see only "Internal error" and lose the key actionable hint.
    ["data", "details"],
    ["data", "reason"],
    ["data", "error", "message"],
    ["data", "error", "detail"],
    ["data", "error", "details"],
    // forge-cli puts the model/network error summary under data.forge.error.
    // Previously the UI read only data.error, so the already structured provider root cause was still covered by "Internal error".
    ["data", "forge", "error", "message"],
    ["data", "forge", "error", "detail"],
    ["data", "forge", "error", "details"],
  ];
  for (const path of messagePaths) {
    push(readValueByPath(record, path));
  }

  return result;
}

function collectMessageCandidates(error: unknown): string[] {
  const result: string[] = [];
  const push = (value: unknown) => {
    const normalized = normalizeString(value);
    if (!normalized || result.includes(normalized)) {
      return;
    }
    result.push(normalized);
  };

  if (error instanceof Error) {
    push(error.message);
  }

  if (typeof error === "string") {
    const parsed = tryParseJsonString(error);
    if (isObjectRecord(parsed)) {
      for (const candidate of collectMessageCandidatesFromRecord(parsed)) {
        push(candidate);
      }
      if (result.length > 0) {
        return result;
      }
    }
    // task_error is commonly a JSON string; the message/detail in it is shown first,
    // and only when no structured field can be parsed does it fall back to the whole raw string.
    push(error);
    return result;
  }

  if (isObjectRecord(error)) {
    for (const candidate of collectMessageCandidatesFromRecord(error)) {
      push(candidate);
      const parsed = tryParseJsonString(candidate);
      if (isObjectRecord(parsed)) {
        for (const nestedCandidate of collectMessageCandidatesFromRecord(parsed)) {
          push(nestedCandidate);
        }
      }
    }
    return result;
  }

  push(String(error));
  return result;
}

function readFirstStringFromPaths(
  error: unknown,
  paths: Array<readonly string[]>,
): string | undefined {
  const record = isObjectRecord(error)
    ? error
    : typeof error === "string"
      ? tryParseJsonString(error)
      : null;
  if (!isObjectRecord(record)) {
    return undefined;
  }

  for (const path of paths) {
    const value = normalizeString(readValueByPath(record, path));
    if (value) {
      return value;
    }
  }
  return undefined;
}

function readFirstAttributionFromPaths(error: unknown): ErrorAttribution | undefined {
  const record = isObjectRecord(error)
    ? error
    : typeof error === "string"
      ? tryParseJsonString(error)
      : null;
  if (!isObjectRecord(record)) {
    return undefined;
  }

  const paths: Array<readonly string[]> = [
    ["attribution"],
    ["data", "attribution"],
    ["data", "error", "attribution"],
    ["data", "forge", "error", "attribution"],
  ];
  for (const path of paths) {
    const parsed = errorAttributionSchema.safeParse(readValueByPath(record, path));
    if (parsed.success) {
      return parsed.data;
    }
  }
  return undefined;
}

export function normalizeSparkUiError(
  error: unknown,
  options: NormalizeSparkUiErrorOptions = {},
): SparkUiError {
  const candidates = collectMessageCandidates(error);
  // forge-cli has already put the provider/network root cause into detail or data.forge.error,
  // while the outer layer may still keep wrapper text such as "Internal error". The main hint prefers a non-generic candidate, so the root cause is not covered.
  const primaryMessage =
    candidates.find((candidate) => !GENERIC_SPARK_UI_ERROR_MESSAGES.has(candidate)) ??
    candidates[0] ??
    options.fallbackMessage ??
    "Internal error";
  const detailMessage = candidates.find(
    (candidate) => candidate !== primaryMessage && !GENERIC_SPARK_UI_ERROR_MESSAGES.has(candidate),
  );
  const codeFromError = readFirstStringFromPaths(error, [
    ["code"],
    ["providerCode"],
    ["data", "code"],
    ["data", "error", "code"],
    ["data", "forge", "error", "code"],
    // turn-errors writes the provider business code to summary.code; some chains still land it only in context.providerCode.
    ["data", "forge", "error", "context", "providerCode"],
    ["data", "error", "context", "providerCode"],
    ["context", "providerCode"],
  ]);
  const detailFromError = readFirstStringFromPaths(error, [
    ["detail"],
    ["data", "detail"],
    ["data", "error", "detail"],
    ["data", "forge", "error", "detail"],
  ]);
  const underlyingErrorMessage = readFirstStringFromPaths(error, [
    ["underlyingErrorMessage"],
    ["data", "underlyingErrorMessage"],
    ["data", "error", "underlyingErrorMessage"],
    ["data", "forge", "error", "underlyingErrorMessage"],
  ]);
  const underlyingErrorDetail = readFirstStringFromPaths(error, [
    ["underlyingErrorDetail"],
    ["data", "underlyingErrorDetail"],
    ["data", "error", "underlyingErrorDetail"],
    ["data", "forge", "error", "underlyingErrorDetail"],
  ]);
  const providerCodeFromDetail = detailFromError?.match(/provider_code=([0-9]+)/)?.[1];
  const verificationRejectedCode = resolveRequestVerificationBusinessCode(
    codeFromError ?? providerCodeFromDetail,
    primaryMessage,
  );
  const traceIdFromError = readFirstStringFromPaths(error, [
    ["traceId"],
    ["data", "traceId"],
    ["data", "error", "traceId"],
    ["data", "forge", "error", "traceId"],
  ]) as TraceId | undefined;
  const taskIdFromError = readFirstStringFromPaths(error, [
    ["taskId"],
    ["data", "taskId"],
    ["data", "error", "taskId"],
    ["data", "forge", "error", "taskId"],
  ]);
  const attribution = readFirstAttributionFromPaths(error);

  return {
    // For some upstream errors the outer code is only PROVIDER_BUSINESS_ERROR,
    // and the real GLM / forge-plan business code is saved only in provider_code=xxxx of the detail.
    // The business code needs to enter the unified error classification layer, otherwise the ChatView quota banner cannot be hit.
    code:
      verificationRejectedCode ??
      providerCodeFromDetail ??
      codeFromError ??
      options.fallbackCode ??
      "UNKNOWN",
    message: primaryMessage,
    detail: detailMessage,
    ...(underlyingErrorMessage ? { underlyingErrorMessage } : {}),
    ...(underlyingErrorDetail ? { underlyingErrorDetail } : {}),
    traceId: options.traceId ?? traceIdFromError,
    taskId: options.taskId ?? taskIdFromError,
    ...(attribution ? { attribution } : {}),
  };
}

export function normalizeRestoredTaskFailureError(meta: SparkTaskMeta): SparkUiError | null {
  if (!meta.lastError) {
    return null;
  }

  // Bugfix: when mobile Web recovers from a disconnect, it may get only an error snapshot and not see the task_error during the disconnect.
  // Without a server-persisted lastError, no fallback copy is made up anymore, to avoid showing an error with no actual root cause.
  return normalizeSparkUiError(meta.lastError, {
    fallbackCode: meta.lastError.code,
    traceId: meta.lastError.traceId ?? meta.traceId,
    taskId: meta.lastError.taskId ?? meta.taskId,
  });
}
