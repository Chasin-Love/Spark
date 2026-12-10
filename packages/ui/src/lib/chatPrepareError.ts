import {
  normalizeUnknownError,
  SPARK_AGENT_PROVIDER_NOT_READY_CODE,
  type SparkProvider,
  type SparkError,
} from "@spark/shared";
import { normalizeSparkUiError } from "@/lib/forgeUiError.js";

export const MODEL_CONFIG_MISSING_UI_ERROR_CODE = "model_config_missing";

export type ModelConfigMissingUiError = SparkError & {
  code: typeof MODEL_CONFIG_MISSING_UI_ERROR_CODE;
};

export function buildModelConfigMissingUiError(): ModelConfigMissingUiError {
  // provider_not_ready is the process-start gate's internal wait reason; shown directly it would be read as an
  // Agent failure. The draft home page uniformly projects it into the stable code of the existing modelConfigMissing banner.
  return {
    code: MODEL_CONFIG_MISSING_UI_ERROR_CODE,
    message: "No usable model provider is configured.",
  };
}

export function isProviderNotReadyError(error: unknown): boolean {
  return (
    normalizeUnknownError(error).code === SPARK_AGENT_PROVIDER_NOT_READY_CODE
  );
}

interface WorkspacePrepareErrorContext {
  workspacePath: string;
  provider: SparkProvider;
  reason:
    | "mount"
    | "retry"
    | "first-send"
    | "select-provider"
    | "reload-session"
    | "sync-model-config";
  attempt: number;
  maxAttempts: number;
  taskId?: string;
  displayMessage?: string;
}

function buildWorkspacePrepareDetail(
  context: WorkspacePrepareErrorContext,
): string {
  return (
    `workspace=${context.workspacePath} ` +
    `provider=${context.provider} ` +
    `reason=${context.reason} ` +
    `attempt=${context.attempt}/${context.maxAttempts}`
  );
}

function stringifyUnknownValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === null) {
    return "null";
  }
  if (value === undefined) {
    return "undefined";
  }
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }

  try {
    const serialized = JSON.stringify(value);
    if (serialized !== undefined) {
      return serialized;
    }
  } catch {
    // Some error objects carry circular references; when serialization fails fall back to String, to avoid a second throw covering the original error.
  }

  return String(value);
}

export function getChatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name || String(err);
  }

  if (typeof err === "object" && err !== null && "message" in err) {
    const message = (err as { message?: unknown }).message;
    const normalizedMessage = stringifyUnknownValue(message);
    if (normalizedMessage !== "undefined" && normalizedMessage.length > 0) {
      return normalizedMessage;
    }
  }

  return stringifyUnknownValue(err);
}

function buildDisplayErrorInput(
  err: unknown,
  displayMessage: string | undefined,
): unknown {
  if (!displayMessage) {
    return err;
  }

  const displayError = new Error(displayMessage) as Error &
    Record<string, unknown>;
  if (err instanceof Error) {
    displayError.name = err.name;
    displayError.stack = err.stack;
  }

  if (typeof err === "object" && err !== null) {
    const errorRecord = err as Record<string, unknown>;
    for (const key of [
      "code",
      "data",
      "detail",
      "details",
      "providerCode",
      "taskId",
      "traceId",
      "attribution",
    ] as const) {
      const value = errorRecord[key];
      if (value !== undefined) {
        displayError[key] = value;
      }
    }
  }

  return displayError;
}

export function buildWorkspacePrepareUiError(
  err: unknown,
  context: WorkspacePrepareErrorContext,
): SparkError & { detail?: string } {
  const normalizedError = normalizeSparkUiError(
    buildDisplayErrorInput(err, context.displayMessage),
    {
      fallbackCode: "WORKSPACE_PREPARE_FAILED",
      taskId: context.taskId,
    },
  );
  if (normalizedError.detail) {
    return normalizedError;
  }

  return {
    ...normalizedError,
    detail: buildWorkspacePrepareDetail(context),
  };
}

export function buildCachedWorkspacePrepareUiError(
  message: string,
  cachedError: (SparkError & { detail?: string }) | null | undefined,
  context: WorkspacePrepareErrorContext,
): SparkError & { detail?: string } {
  if (cachedError?.message === message) {
    // Bugfix: workspaceInit currently caches only the bare message; when returning to the page hits the failed short-circuit,
    // the structured code of the previous prepare round must be reused, otherwise a missing model config shows the CLI's raw text again.
    return cachedError.detail
      ? cachedError
      : {
          ...cachedError,
          detail: buildWorkspacePrepareDetail(context),
        };
  }

  return buildWorkspacePrepareUiError(new Error(message), context);
}
