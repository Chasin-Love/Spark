/**
 * Diagnostics for an abnormal exit of the Agent runtime process: extracts the error name, error code, summary and fingerprint from the exit code and the stderr tail.
 * A pure function with no IO, shared by desktop stability reporting and the Host-side exit prompt; the behavior contract is described in
 * docs/monitoring/agent-process-crash-arms.md「perf_agent_crash」。
 */
import { createHash } from "node:crypto";

export const AGENT_CRASH_ERROR_DETAIL_MAX_LENGTH = 4_000;

/**
 * The exception code Chromium / PartitionAlloc uses on Windows to terminate the process when a memory allocation fails
 * (kOomExceptionCode in base and partition_alloc). The Agent runtime runs inside the same Electron executable
 * as ELECTRON_RUN_AS_NODE, and when the system's committable memory is exhausted it exits with this code and writes nothing to stderr.
 */
export const WINDOWS_NATIVE_OUT_OF_MEMORY_EXIT_CODE = 0xe0000008;

export type AgentProcessExitCause = "native_out_of_memory";

/**
 * Only exit codes that can definitely explain the cause are recognized. Other platforms have no equally certain signature: on Linux/macOS a Chromium allocation failure goes through
 * IMMEDIATE_CRASH (SIGTRAP/SIGILL, the same as any CHECK failure), and the kernel OOM killer and macOS jetsam
 * send SIGKILL (the same as a manual kill -9), so out-of-memory is not inferred from signals.
 */
export function classifyAgentProcessExitCause(
  exitCode: number | null | undefined,
): AgentProcessExitCause | undefined {
  if (typeof exitCode !== "number" || !Number.isFinite(exitCode)) return undefined;
  // A Windows exit code is a DWORD; Node reports the unsigned value, and some channels may give a signed int32, so all are compared as 32-bit unsigned.
  return exitCode >>> 0 === WINDOWS_NATIVE_OUT_OF_MEMORY_EXIT_CODE
    ? "native_out_of_memory"
    : undefined;
}

export type AgentDiagnosticClass = "oom" | "sqlite" | "errno" | "generic" | "none";

export interface AgentCrashDiagnostic {
  errorName: string;
  errorCode: string;
  errorMessage: string;
  errorStack: string;
  errorFingerprint: string;
  diagnosticClass: AgentDiagnosticClass;
}

export interface AgentProcessExitDiagnosticInput {
  exitCode: number | null;
  signal: string | null;
  stderrTail?: readonly string[];
  workspacePath: string;
}

export interface AgentProcessSpawnDiagnosticInput {
  errorName?: string;
  errorCode?: string;
  errorMessage: string;
  errorStack?: string;
  workspacePath: string;
}

const AGENT_CRASH_SENSITIVE_ASSIGNMENT_PATTERN =
  /(["']?(?:api[-_]?key|authorization|cookie|credential|password|secret|token)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi;
const AGENT_CRASH_AUTH_SCHEME_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
// A cookie value is the multi-segment `a=1; b=2`, and the assignment rule stops at the first `;`, so the later segments would be reported as is. A quoted value is replaced only up to
// the closing quote and the quotes are kept (the `"code":"ECONNRESET"` later on the same line is still needed to get the error code); an unquoted one is replaced to the end of the line.
const AGENT_CRASH_COOKIE_PATTERN =
  /(["']?(?:set-)?cookie["']?\s*[:=]\s*)(?:(["'])(?:\\.|(?!\2)[^\\])*\2|[^\r\n]*)/gi;
const AGENT_CRASH_API_KEY_PATTERN = /\b(sk-)[A-Za-z0-9_-]{16,}\b/gi;
const AGENT_CRASH_UUID_PATTERN =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi;
const AGENT_CRASH_STACK_LOCATION_PATTERN = /:\d+:\d+/g;
const AGENT_CRASH_POSIX_HOME_PATTERN = /\/(?:Users|home)\/[^/\s"'`()[\]{}<>]+/g;
const AGENT_CRASH_WINDOWS_HOME_PATTERN = /\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`()[\]{}<>]+/gi;
const AGENT_CRASH_WINDOWS_ABSOLUTE_PATH_PATTERN =
  /\b[A-Za-z]:[\\/](?:[^\\/\s"'`()[\]{}<>:]+[\\/])*[^\\/\s"'`()[\]{}<>:]+/g;
const AGENT_CRASH_POSIX_ABSOLUTE_PATH_PATTERN =
  /\/(?:[^/\s"'`()[\]{}<>:]+\/)*[^/\s"'`()[\]{}<>:]+/g;
const AGENT_CRASH_KNOWN_PATH_PLACEHOLDER_PATTERN = /<(?:workspace|home)>[^\s"'`()[\]{}<>]*/g;
const AGENT_OOM_LINE_PATTERN = /\b(?:JavaScript heap out of memory|Reached heap limit)\b/i;
/**
 * A single property line when util.inspect prints an object (`server: 'ESA',`, `responseStatus: 429,`).
 * They are the content of an object dump, not an error summary; values are limited to literals, so `Error: ENOENT: ...` is not swallowed.
 */
const AGENT_INSPECTED_PROPERTY_LINE_PATTERN =
  /^["']?[\w$-]+["']?\s*:\s*(?:'[^']*'|"[^"]*"|-?\d[\d.e+-]*|true|false|null|undefined|\*{3}REDACTED\*{3}|<[\w-]+>|\[[\w ]+\])\s*,?$/i;

/**
 * The errno names publicly exposed by Node / libuv. Only these names count as errno: the old logic treated any word starting with a capital E
 * (`server: 'ESA'`, `END`, `ENV` in HTTP response headers) as an errno.
 */
const NODE_ERRNO_CODES = new Set([
  "E2BIG",
  "EACCES",
  "EADDRINUSE",
  "EADDRNOTAVAIL",
  "EAFNOSUPPORT",
  "EAGAIN",
  "EAI_ADDRFAMILY",
  "EAI_AGAIN",
  "EAI_BADFLAGS",
  "EAI_BADHINTS",
  "EAI_CANCELED",
  "EAI_FAIL",
  "EAI_FAMILY",
  "EAI_MEMORY",
  "EAI_NODATA",
  "EAI_NONAME",
  "EAI_OVERFLOW",
  "EAI_PROTOCOL",
  "EAI_SERVICE",
  "EAI_SOCKTYPE",
  "EALREADY",
  "EBADF",
  "EBUSY",
  "ECANCELED",
  "ECHARSET",
  "ECONNABORTED",
  "ECONNREFUSED",
  "ECONNRESET",
  "EDESTADDRREQ",
  "EEXIST",
  "EFAULT",
  "EFBIG",
  "EFTYPE",
  "EHOSTDOWN",
  "EHOSTUNREACH",
  "EILSEQ",
  "EINTR",
  "EINVAL",
  "EIO",
  "EISCONN",
  "EISDIR",
  "ELOOP",
  "EMFILE",
  "EMLINK",
  "EMSGSIZE",
  "ENAMETOOLONG",
  "ENETDOWN",
  "ENETUNREACH",
  "ENFILE",
  "ENOBUFS",
  "ENODATA",
  "ENODEV",
  "ENOENT",
  "ENOMEM",
  "ENONET",
  "ENOPROTOOPT",
  "ENOSPC",
  "ENOSYS",
  "ENOTCONN",
  "ENOTDIR",
  "ENOTEMPTY",
  "ENOTSOCK",
  "ENOTSUP",
  "ENOTTY",
  "ENXIO",
  "EOVERFLOW",
  "EPERM",
  "EPIPE",
  "EPROTO",
  "EPROTONOSUPPORT",
  "EPROTOTYPE",
  "ERANGE",
  "EREMOTEIO",
  "EROFS",
  "ESHUTDOWN",
  "ESOCKTNOSUPPORT",
  "ESPIPE",
  "ESRCH",
  "ETIMEDOUT",
  "ETXTBSY",
  "EXDEV",
  // The libuv / os.constants.errno names not covered above (getSystemErrorMap lists only the current platform's mapping,
  // and EOPNOTSUPP has the same value as ENOTSUP on Linux, so it is not in it).
  "EBADMSG",
  "ECHILD",
  "EDEADLK",
  "EDOM",
  "EDQUOT",
  "EIDRM",
  "EINPROGRESS",
  "EMULTIHOP",
  "ENETRESET",
  "ENOEXEC",
  "ENOLCK",
  "ENOLINK",
  "ENOMSG",
  "ENOSR",
  "ENOSTR",
  "EOPNOTSUPP",
  "ESTALE",
  "ETIME",
  "EUNATCH",
  "EWOULDBLOCK",
  // The error codes of the Node dns module (c-ares / getaddrinfo), such as `getaddrinfo ENOTFOUND host`.
  // EOF is not included: it is too common in ordinary text and would replay the false positives like `ESA`.
  "EADDRGETNETWORKPARAMS",
  "EBADFAMILY",
  "EBADFLAGS",
  "EBADHINTS",
  "EBADNAME",
  "EBADQUERY",
  "EBADRESP",
  "EBADSTR",
  "ECANCELLED",
  "EDESTRUCTION",
  "EFILE",
  "EFORMERR",
  "ELOADIPHLPAPI",
  "ENONAME",
  "ENOTFOUND",
  "ENOTIMP",
  "ENOTINITIALIZED",
  "EREFUSED",
  "ESERVFAIL",
  "ETIMEOUT",
]);

function truncateAgentCrashDetail(value: string): string {
  return value.length > AGENT_CRASH_ERROR_DETAIL_MAX_LENGTH
    ? value.slice(0, AGENT_CRASH_ERROR_DETAIL_MAX_LENGTH)
    : value;
}

function redactRemainingAbsolutePaths(value: string): string {
  const protectedPaths: string[] = [];
  const protectedValue = value.replace(AGENT_CRASH_KNOWN_PATH_PLACEHOLDER_PATTERN, (match) => {
    const index = protectedPaths.push(match) - 1;
    return `SPARK_REDACTED_PATH_${index}_TOKEN`;
  });
  const redacted = protectedValue
    .replace(AGENT_CRASH_WINDOWS_ABSOLUTE_PATH_PATTERN, "<path>")
    .replace(AGENT_CRASH_POSIX_ABSOLUTE_PATH_PATTERN, "<path>");
  return protectedPaths.reduce(
    (result, protectedPath, index) =>
      result.replace(`SPARK_REDACTED_PATH_${index}_TOKEN`, protectedPath),
    redacted,
  );
}

/**
 * Credential masking in Agent stderr / error text. The services layer calls it when collecting stderr line by line (which is also written to production logs) and
 * before desktop main reports to ARMS: if the two layers each kept their own copy in a different order, the earlier layer would first break the later layer's
 * matching anchor (if services did the assignment replacement first it would swap out `Bearer`, and main could no longer recognize the token after it).
 * Running it again on already-processed text gives the same result, so the two layers in series are equivalent to running just one.
 */
export function redactAgentDiagnosticSecrets(value: string): string {
  return (
    value
      // First mask Bearer/Basic credentials, then do the assignment replacement: the other way round, in `Authorization: Bearer <token>` only
      // `Bearer` would be replaced as the value, the token would stay in place, and it would no longer match the scheme rule.
      .replace(AGENT_CRASH_AUTH_SCHEME_PATTERN, "$1 <redacted>")
      .replace(AGENT_CRASH_COOKIE_PATTERN, (_match, prefix: string, quote?: string) =>
        quote ? `${prefix}${quote}<redacted>${quote}` : `${prefix}<redacted>`,
      )
      // A quoted value keeps its quotes: if the quotes were removed and it ran again, the cookie rule would treat it as an unquoted value and replace to the end of the line.
      .replace(AGENT_CRASH_SENSITIVE_ASSIGNMENT_PATTERN, (match: string, prefix: string) => {
        const quote = match.charAt(prefix.length);
        return quote === '"' || quote === "'"
          ? `${prefix}${quote}<redacted>${quote}`
          : `${prefix}<redacted>`;
      })
      // A bare key has no assignment prefix and must also be masked.
      .replace(AGENT_CRASH_API_KEY_PATTERN, "$1<redacted>")
  );
}

export function sanitizeAgentCrashDetail(value: string, workspacePath: string): string {
  const withoutWorkspace = workspacePath ? value.split(workspacePath).join("<workspace>") : value;
  // Reason for the fix: the Host reporter is not the only input boundary, and main must mask credentials and bare keys once more before sending RUM.
  return truncateAgentCrashDetail(
    redactAgentDiagnosticSecrets(
      redactRemainingAbsolutePaths(
        withoutWorkspace
          .replace(AGENT_CRASH_WINDOWS_HOME_PATTERN, "<home>")
          .replace(AGENT_CRASH_POSIX_HOME_PATTERN, "<home>"),
      ),
    ),
  );
}

function normalizeAgentCrashFingerprintSource(value: string): string {
  return value
    .replace(/\\/g, "/")
    .replace(AGENT_CRASH_UUID_PATTERN, "<uuid>")
    .replace(AGENT_CRASH_STACK_LOCATION_PATTERN, ":<line>:<column>")
    .replace(/\bpid\s*[:=]\s*\d+\b/gi, "pid=<pid>")
    .replace(AGENT_CRASH_WINDOWS_ABSOLUTE_PATH_PATTERN, "<path>")
    .replace(AGENT_CRASH_POSIX_ABSOLUTE_PATH_PATTERN, "<path>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1_000);
}

function normalizeAgentDiagnosticSummary(value: string): string {
  return truncateAgentCrashDetail(value.replace(/\\/g, "/").trim());
}

function isAgentDiagnosticNoise(line: string): boolean {
  return (
    /^(?:\[Object\]\s*,?\s*)+$/i.test(line) ||
    /\[Object\]/i.test(line) ||
    /^node:(?:events|internal)\b/i.test(line) ||
    /^at\s+/i.test(line) ||
    /^\d+:\s*0x[0-9a-f]+\b/i.test(line) ||
    /^\[\d+:0x[0-9a-f]+\]/i.test(line) ||
    /^<---.*--->$/.test(line) ||
    /^-+\s*(?:Native stack trace|JS stacktrace)\s*-+$/i.test(line) ||
    /^\(node:\d+\)\s*ExperimentalWarning:/i.test(line) ||
    /^\(Use `.*--trace-warnings.*\)$/i.test(line) ||
    /^(?:throw er;|Emitted ['"]error['"] event on .* instance at:)$/i.test(line) ||
    /^[}\]]\s*,?$/.test(line) ||
    /^(?:\{|\[)$/.test(line) ||
    /^["']?[\w-]+["']?\s*:\s*(?:\{|\[)$/.test(line) ||
    // Root cause: the stderr tail of a long-running Agent is often an object dump (response headers line by line) of an HTTP failure from hours ago,
    // The old logic took the first property line as the summary and `server: 'ESA'` as an errno, so crashes were misattributed to unrelated logs.
    AGENT_INSPECTED_PROPERTY_LINE_PATTERN.test(line)
  );
}

// A literal in an object dump such as `code: undefined` is not an error code.
const NON_CODE_LITERALS = new Set(["ERROR", "UNDEFINED", "NULL", "TRUE", "FALSE"]);

function isKnownImplicitErrorCode(code: string): boolean {
  return NODE_ERRNO_CODES.has(code) || code.includes("ERR_") || code.startsWith("SQLITE_");
}

function extractAgentErrorCode(value: string): string {
  const explicit = value.match(/\bcode:\s*["']?([A-Z][A-Z0-9_]+)\b/i)?.[1]?.toUpperCase();
  if (explicit && !NON_CODE_LITERALS.has(explicit)) {
    return explicit;
  }
  // Bare words are scanned only when there is no explicit `code:`; a bare word accepts only real errno names and the ERR_ / SQLITE_ prefixes.
  return (
    value
      .match(/\b(?:[A-Z]+_ERR_[A-Z0-9_]+|ERR_[A-Z0-9_]+|SQLITE_[A-Z0-9_]+|E[A-Z0-9_]{2,})\b/g)
      ?.find(isKnownImplicitErrorCode) ?? ""
  );
}

function isErrnoCode(errorCode: string): boolean {
  return NODE_ERRNO_CODES.has(errorCode);
}

function isSqliteDiagnostic(value: string, errorCode: string): boolean {
  return (
    /^SQLITE_/i.test(errorCode) ||
    /\bSQLiteError\b|\bSQLite\s+(?:migration|database|initialization|lock)\b|\bdatabase (?:is locked|disk image is malformed)\b/i.test(
      value,
    )
  );
}

function classifyAgentDiagnostic(
  value: string,
  errorCode: string,
  hasUsefulSummary: boolean,
): AgentDiagnosticClass {
  if (AGENT_OOM_LINE_PATTERN.test(value)) {
    return "oom";
  }
  if (isSqliteDiagnostic(value, errorCode)) {
    return "sqlite";
  }
  if (isErrnoCode(errorCode)) {
    return "errno";
  }
  return hasUsefulSummary ? "generic" : "none";
}

export function createAgentCrashFingerprint(parts: string[]): string {
  return createHash("sha256")
    .update(parts.map(normalizeAgentCrashFingerprintSource).join("|"))
    .digest("hex")
    .slice(0, 16);
}

function formatExitCode(exitCode: number): string {
  return `0x${(exitCode >>> 0).toString(16).toUpperCase().padStart(8, "0")}`;
}

export function parseAgentProcessExitDiagnostic(
  event: AgentProcessExitDiagnosticInput,
): AgentCrashDiagnostic {
  const errorStack = sanitizeAgentCrashDetail(
    event.stderrTail?.join("\n") ?? "",
    event.workspacePath,
  );
  if (classifyAgentProcessExitCause(event.exitCode) === "native_out_of_memory") {
    // The exit code has already fixed the cause; stderr is only earlier history, kept in errorStack and taking no part in the summary and fingerprint,
    // so the same class of crash aggregates under the same fingerprint.
    const errorMessage = `Native memory allocation failed (exit code ${formatExitCode(event.exitCode!)})`;
    return {
      errorName: "AgentOutOfMemory",
      errorCode: "ERR_OUT_OF_MEMORY",
      errorMessage,
      errorStack,
      diagnosticClass: "oom",
      errorFingerprint: createAgentCrashFingerprint([
        "AgentOutOfMemory",
        "ERR_OUT_OF_MEMORY",
        errorMessage,
        "",
      ]),
    };
  }
  const lines = errorStack
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  // Root cause of the bug: the old logic took the first non-empty stderr line as the summary, so [Object], GC headers and
  // native addresses in real data covered up the actual OOM / SQLite / errno. First rule out structural noise, then pick lines by diagnostic certainty.
  const usefulLines = lines.filter((line) => !isAgentDiagnosticNoise(line));
  const oomLine = usefulLines.find((line) => AGENT_OOM_LINE_PATTERN.test(line));
  const stackErrorCode = extractAgentErrorCode(errorStack);
  const sqliteLine = usefulLines.find(
    (line) => !/ExperimentalWarning:/i.test(line) && isSqliteDiagnostic(line, stackErrorCode),
  );
  const errnoLine = usefulLines.find((line) => isErrnoCode(extractAgentErrorCode(line)));
  const errorLine =
    oomLine ??
    sqliteLine ??
    errnoLine ??
    usefulLines.find((line) => /^(?:[A-Za-z_$][\w$]*Error|Error):\s*/.test(line)) ??
    usefulLines.find((line) => /\b(?:Exception|fatal|panic|process exited)\b/i.test(line)) ??
    usefulLines[0];
  const errorMatch = errorLine?.match(/^([A-Za-z_$][\w$]*Error|Error):\s*(.*)$/);
  const errorName = oomLine ? "AgentOutOfMemory" : (errorMatch?.[1] ?? "AgentProcessExit");
  const fallbackMessage = `Agent process exited unexpectedly (code=${event.exitCode ?? "null"}, signal=${event.signal ?? "null"})`;
  const errorMessage = normalizeAgentDiagnosticSummary(
    (oomLine ? oomLine.replace(/^FATAL ERROR:\s*/i, "") : errorMatch?.[2]?.trim()) ||
      errorLine ||
      fallbackMessage,
  );
  const errorCode = oomLine
    ? "ERR_OUT_OF_MEMORY"
    : extractAgentErrorCode(`${errorMessage}\n${errorStack}`);
  const diagnosticClass = classifyAgentDiagnostic(
    `${errorMessage}\n${errorStack}`,
    errorCode,
    errorLine != null,
  );
  return {
    errorName,
    errorCode,
    errorMessage,
    errorStack,
    diagnosticClass,
    errorFingerprint: createAgentCrashFingerprint([
      errorName,
      errorCode,
      errorMessage,
      lines.find((line) => line.startsWith("at ")) ?? "",
    ]),
  };
}

export function parseAgentProcessSpawnDiagnostic(
  event: AgentProcessSpawnDiagnosticInput,
): AgentCrashDiagnostic {
  const errorName = event.errorName || "Error";
  const errorCode = event.errorCode ?? "";
  const errorMessage = sanitizeAgentCrashDetail(event.errorMessage, event.workspacePath);
  const errorStack = sanitizeAgentCrashDetail(event.errorStack ?? "", event.workspacePath);
  const diagnosticClass = classifyAgentDiagnostic(
    `${errorMessage}\n${errorStack}`,
    errorCode,
    Boolean(errorMessage),
  );
  return {
    errorName,
    errorCode,
    errorMessage,
    errorStack,
    diagnosticClass,
    errorFingerprint: createAgentCrashFingerprint([
      errorName,
      errorCode,
      errorMessage,
      errorStack.split(/\r?\n/).find((line) => line.trim().startsWith("at ")) ?? "",
    ]),
  };
}
