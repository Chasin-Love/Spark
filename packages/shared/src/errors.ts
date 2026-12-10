function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeErrorCode(value: unknown): string | undefined {
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return String(value);
  }

  return undefined;
}

function getErrorCandidate(error: unknown): unknown {
  if (!isRecord(error) || !("error" in error) || !isRecord(error.error)) {
    return error;
  }

  if ("message" in error.error || "code" in error.error) {
    return error.error;
  }

  return error;
}

export interface NormalizedUnknownError {
  message: string;
  code?: string;
}

export const SPARK_FILE_LOCK_TIMEOUT_ERROR_CODE = "SPARK_FILE_LOCK_TIMEOUT" as const;

export function stringifyUnknownValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === null) {
    return "null";
  }
  if (value === undefined) {
    return "undefined";
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }

  try {
    const serialized = JSON.stringify(value);
    if (serialized !== undefined) {
      return serialized;
    }
  } catch {
    // Some protocol error objects carry circular references.
    // The JSON serialization exception is swallowed here, to avoid creating a second error when displaying the raw error.
  }

  return String(value);
}

export function normalizeUnknownError(error: unknown): NormalizedUnknownError {
  const candidate = getErrorCandidate(error);
  if (candidate instanceof Error) {
    const errorWithCode = candidate as Error & { code?: unknown };
    return {
      // In some runtimes Error.message may be an empty string.
      // Here fall back in the order message -> name -> String, to ensure the frontend can always get displayable text.
      message: candidate.message || candidate.name || String(candidate),
      code: normalizeErrorCode(errorWithCode.code),
    };
  }

  if (isRecord(candidate)) {
    const code = "code" in candidate ? normalizeErrorCode(candidate.code) : undefined;
    const message =
      "message" in candidate
        ? stringifyUnknownValue(candidate.message)
        : stringifyUnknownValue(candidate);

    return {
      message:
        message !== "undefined" && message.length > 0 ? message : stringifyUnknownValue(candidate),
      code,
    };
  }

  return {
    message: stringifyUnknownValue(candidate),
  };
}

export function isSparkFileLockTimeoutError(error: unknown): boolean {
  return normalizeUnknownError(error).code === SPARK_FILE_LOCK_TIMEOUT_ERROR_CODE;
}

/**
 * The list of error patterns for workspace Spark Agent warm-up that cannot be retried automatically.
 *
 * These errors represent deterministic configuration/installation/authentication problems, and retrying will not make them better.
 * Also used for the MCP-fallback degradation judgment: when these patterns hit, no MCP degradation is done, because the error is unrelated to MCP.
 */
export const NON_RETRYABLE_WORKSPACE_PREPARE_ERROR_PATTERNS = [
  "binary not found",
  "not installed correctly",
  "binary not found",
  "not installed",
  "the process exited before initialize",
  "initialize timed out",
  "the process failed to start",
  "optional dependency was not installed",
  "Cannot find package '@openai/codex-",
  "Missing optional dependency @openai/codex-",
  "Missing Codex runtime files",
  "Gemini API key is missing or not configured",
  "Please fix the configuration file(s)",
  "Expected property name or '}' in JSON",
  "automatic retry paused",
  "session/new timed out",
  "opencode runtime crashed",
  // Chinese originals kept: the agent runtime can still report these in Chinese.
  "binary 未找到",
  "未正确安装",
  "initialize 前进程已退出",
  "initialize 超时",
  "进程启动失败",
  "已暂停自动重试",
  "session/new 超时",
  "opencode runtime 崩溃",
] as const;

/**
 * Additional error patterns that cannot be degraded by MCP-fallback.
 *
 * A session/new timeout means the agent itself is stuck on startup/login, unrelated to MCP, and degrading would not help.
 */
export const NON_MCP_FALLBACK_EXTRA_ERROR_PATTERNS = ["session/new timed out"] as const;

const OPENCODE_RUNTIME_CRASH_ERROR_PATTERNS = [
  "opencode runtime crashed",
  "opencode runtime crashed",
  "bun has crashed",
  "segmentation fault",
  "panic(main thread)",
  "code=3221226505",
] as const;

/**
 * Judge whether an error message represents a deterministic failure, which should not automatically retry workspace Spark Agent warm-up.
 */
export function isNonRetryableWorkspacePrepareError(errorMessage: string): boolean {
  const normalizedMessage = errorMessage.toLowerCase();
  return NON_RETRYABLE_WORKSPACE_PREPARE_ERROR_PATTERNS.some((pattern) =>
    normalizedMessage.includes(pattern.toLowerCase()),
  );
}

/**
 * Judge whether OpenCode hit a Bun/runtime crash.
 *
 * Such errors differ from a missing configuration: rebuilding the process in a short time may recover, but when they appear consecutively automatic retries should stop,
 * to avoid the UI showing only a generic "connection closed" and dragging the user into a pointless 5/5 wait.
 */
export function isOpenCodeRuntimeCrashError(errorMessage: string): boolean {
  const normalizedMessage = errorMessage.toLowerCase();
  return OPENCODE_RUNTIME_CRASH_ERROR_PATTERNS.some((pattern) =>
    normalizedMessage.includes(pattern.toLowerCase()),
  );
}
