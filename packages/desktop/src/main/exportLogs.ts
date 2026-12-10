/* eslint-disable max-lines -- the log-export flow involves file collection, redaction and packaging; keeping it together is easier to troubleshoot and keep consistent */
import { constants, createReadStream, createWriteStream } from "node:fs";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, posix } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import { CLI_MEMORY_DIAGNOSTIC_DIRECTORY, CLI_MEMORY_FILE_PATTERN } from "@spark/shared";

import {
  createFeedbackDiagnosticArchive,
  getAppConfigDir,
  getExportLogDir as getDefaultExportLogDir,
  getExportLogStageDir as getDefaultExportLogStageDir,
  getFeedbackLogArchiveDir as getDefaultFeedbackLogArchiveDir,
} from "@spark/services/node";
import { createAboutSnapshot, formatAboutDetail, readBuildMetadata } from "./about.js";
import { logger } from "./logger.js";

function getSparkDataDir() {
  return getAppConfigDir();
}

function getSparkCliDir() {
  return join(homedir(), ".spark", "cli");
}

function getSparkCliLogDir() {
  return join(getSparkCliDir(), "log");
}

/**
 * The Computer Use Helper's run directory. On macOS the Helper is launched by LaunchServices and its stderr is discarded by the system,
 * so it tees lifecycle and background-input diagnostics to `<socket>.exit.log` (see zcode-cua
 * helperExitLogPathFor). The same directory also holds `.tokens` broker credentials, so collection must whitelist by filename.
 */
function getCuaHelperRunDir() {
  return join(homedir(), ".spark", "computer-use", "run");
}

function isCuaHelperDiagnosticFileName(fileName: string): boolean {
  return fileName.endsWith(".exit.log");
}

interface LogArchiveFileEntry {
  absolutePath: string;
  archivePath: string;
}

interface LogArchiveArtifacts {
  files: LogArchiveFileEntry[];
  aboutContent: string;
}

interface CreateLogArchiveArtifactsOptions {
  now?: () => Date;
  lookbackDays?: number;
}

interface LogArchiveSkippedFileEntry {
  absolutePath: string;
  archivePath: string;
  error: string;
}

interface ExportLogsDependencies {
  now?: () => Date;
  getSparkDataDir?: () => string;
  getExportLogStageDir?: () => string;
  getExportLogDir?: () => string;
  createLogArchiveArtifacts?: (
    sourceDir: string,
    options?: CreateLogArchiveArtifactsOptions,
  ) => Promise<LogArchiveArtifacts>;
  writeLogArchiveZip?: (
    outputPath: string,
    artifacts: LogArchiveArtifacts,
    options?: WriteLogArchiveZipOptions,
  ) => Promise<void>;
  writeLogArchiveDirectory?: (outputPath: string, artifacts: LogArchiveArtifacts) => Promise<void>;
  showItemInFolder?: (path: string) => Promise<void> | void;
}

interface WriteLogArchiveZipOptions {
  stageRootDir?: string;
}

interface CreateFeedbackLogArchiveFromExportLogsOptions {
  now?: () => Date;
  outputRootDir?: string;
  stageRootDir?: string;
  onProgress?: (event: { processedBytes: number; totalBytes: number }) => void;
}

function formatTimestamp(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function normalizeArchivePath(path: string): string {
  return path.replaceAll("\\", "/");
}

function escapeRegExp(path: string): string {
  return path.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
}

function globPatternToRegExp(pattern: string): RegExp {
  const normalizedPattern = normalizeArchivePath(pattern);
  return new RegExp(`^${normalizedPattern.split("*").map(escapeRegExp).join(".*")}$`);
}

/**
 * Glob patterns to exclude from the exported log archive.
 * Each pattern is relative to the source directory being archived.
 */
const ZIP_EXCLUDE_PATTERNS: string[] = [];

const ZIP_EXCLUDE_REGEXES = ZIP_EXCLUDE_PATTERNS.map(globPatternToRegExp);
const RETIRED_ACP_RUNTIME_ARCHIVE_PATHS = [
  "acp-auth",
  "acp-config",
  "acp-stream-diagnostics",
  "acp-traffic-proxy",
] as const;
const HIGH_VOLUME_RUNTIME_ARCHIVE_PATHS = ["dev"] as const;
const DOCSHOT_ARCHIVE_PATH_PREFIXES = ["docshot-backup-"] as const;
const DOCSHOT_ARCHIVE_PATHS = ["docshot-assets"] as const;
const NON_LOG_STATE_ARCHIVE_PATHS = [
  "agent-config",
  "certs",
  "repo-snapshots",
  "repo-wiki",
  "sessions",
  "session-bindings",
  "checkpoints",
] as const;
const SENSITIVE_CREDENTIAL_ARCHIVE_FILE_NAMES = new Set(["credentials.json", ".credentials.json"]);
const EXCLUDED_ARCHIVE_DIRECTORY_NAMES = new Set(["debug"]);
const DEFAULT_LOG_EXPORT_LOOKBACK_DAYS = 3;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
const REDACTED_PLACEHOLDER = "***REDACTED***";
// Sensitive key-name "families": any key name containing these substrings counts as sensitive (catch-all wildcards),
// covering custom namings (like db_password, my_secret, x-conn-string) without enumerating each exactly.
// Note: `token` / `auth` etc. are loose substrings, paired with the whitelist below to exclude collateral hits (like input_tokens, author).
const SENSITIVE_KEY_SUBSTRING_PATTERN = [
  "password",
  "passwd",
  "pwd",
  "secret",
  "token",
  "credential",
  "api(?:_|-)?key",
  "access(?:_|-)?key",
  "private(?:_|-)?key",
  "auth",
  "cookie",
  "dsn",
  "conn(?:ection)?(?:_|-)?str(?:ing)?",
  "database(?:_|-)?url",
  "db(?:_|-)?url",
].join("|");
const SENSITIVE_KEY_NAME_REGEX = new RegExp(`(?:${SENSITIVE_KEY_SUBSTRING_PATTERN})`, "i");
// Whitelist: common key names that hit a sensitive substring but are not actually secrets, avoiding stripping context troubleshooting needs.
// Arbitrary "*_tokens" must not be whitelisted wholesale, or access_tokens/session_tokens would be exported verbatim;
// max_tokens/budget_tokens are model output and thinking budgets, not credentials, and must stay to judge whether a provider request hit its cap;
// so only explicit LLM token count/budget fields pass here, plus ordinary words containing "auth" like author/authority.
// Numbers under sensitive keys also get redacted, so count keys must be listed one by one: prefixes consist only of "counting words" (no access/session/
// refresh/id/read/write appearing alone), covering every provider's usage fields (cache_read_input_tokens,
// ephemeral_5m_input_tokens, *_tokens_details, max_completion_tokens, *TokenCount) and Spark's internal
// camelCase counts (cacheReadTokens, maxOutputTokens). buildSnapshot is a snapshot duration, a collateral hit on the "dsn" substring.
// The "_" below is a key-name separator placeholder, uniformly swapped for "an optional _ or -" after the whole regex is assembled (camelCase compatible).
const TOKEN_COUNT_KEY_PREFIX_PATTERN = [
  "prompt",
  "completion",
  "total",
  "input",
  "output",
  "reasoning",
  "max",
  "budget",
  "audio",
  "candidates",
  "thoughts",
  "accepted_prediction",
  "rejected_prediction",
  "tool_use_prompt",
  "max_output",
  "max_completion",
  "prompt_cache_(?:hit|miss)",
  "(?:un)?cached(?:_(?:read|write|content))?(?:_input)?",
  "cache_(?:read|write|creation)(?:_input)?",
  "ephemeral_\\d+[mh]_input",
].join("|");
const NON_SENSITIVE_KEY_NAME_ALLOWLIST_REGEX = new RegExp(
  [
    "^(?:public_key|keywords?|tokenizer|token_count|build_snapshot|author(?:s|ity|ed)?",
    `|(?:total_)?(?:${TOKEN_COUNT_KEY_PREFIX_PATTERN})_(?:tokens(?:_details)?|token_count))$`,
  ]
    .join("")
    .replaceAll("_", "(?:_|-)?"),
  "i",
);

function isSensitiveKeyName(keyName: string): boolean {
  if (NON_SENSITIVE_KEY_NAME_ALLOWLIST_REGEX.test(keyName)) {
    return false;
  }
  return SENSITIVE_KEY_NAME_REGEX.test(keyName);
}

// The regexes below first loosely capture "key name + value", then isSensitiveKeyName decides whether to redact,
// so the key-name blacklist is no longer a hardcoded list but "sensitive families + wildcards + whitelist exceptions".
// The third branch captures only an object's/array's opening bracket, and redactJsonStyleValues replaces the whole section by bracket matching (see that function).
const JSON_STYLE_SENSITIVE_VALUE_REGEX =
  /(["'])([A-Za-z0-9_.-]+)\1(\s*:\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[[{]|[^,\r\n}\]]+)/g;
const ASSIGNMENT_STYLE_SENSITIVE_VALUE_REGEX =
  /((?:^|\n)[ \t]*)([A-Za-z0-9_.-]+)([ \t]*=[ \t]*)([^\r\n#]+)/g;
const HEADER_STYLE_SENSITIVE_VALUE_REGEX =
  /((?:^|\n)[ \t]*)([A-Za-z0-9-]+)([ \t]*:[ \t]*)([^\r\n]+)/g;
// The Bearer, URL query and connection-string rules match staging: quotes and backslashes inside a value are always content.
// JSONL lines are already redacted structurally; here only decoded strings and unparseable text lines are handled. Stopping at quotes to protect JSON
// embedded in text would export passphrases like `p"a"s`, `ex'ample` in whole or in part verbatim (reproduced twice in review).
// The cost is that embedded JSON in a text line may get one extra section replaced (e.g. swallowing up to the next field's @), losing only context, leaking nothing.
const BEARER_TOKEN_REGEX = /(Bearer\s+)([^\s"']+)/g;
const QUERY_TOKEN_REGEX =
  /([?&](?:key|api(?:_|-)?key|access(?:_|-)?token|refresh(?:_|-)?token|token|password|passwd|pwd|secret|client(?:_|-)?secret|auth(?:_|-)?token|session(?:_|-)?token)=)([^&#\s]+)/gi;
// Redact by "value shape": the credential part of a connection string scheme://user:pass@host,
// covering postgres/mysql/mongodb/redis/amqp database connection info without relying on key names. Scheme and host stay for troubleshooting.
// The username segment may be empty to cover redis://:password@host; the password segment greedily matches to the last @ (the host segment has no @),
// so a password containing a bare @ (like P@ssw0rd) also redacts as one whole section, leaving no fragment.
const CONNECTION_STRING_CREDENTIALS_REGEX =
  /\b([a-z][a-z0-9+.-]*:\/\/)([^:/\s]*):([^/\s]+)@(?=[^@/\s])/gi;
// The recursion depth cap of structured redaction. Real logs stay well under a few dozen levels; over-cap lines become a placeholder line wholesale, avoiding a stack overflow interrupting the export.
const MAX_JSON_REDACTION_DEPTH = 256;
const JSON_DEPTH_EXCEEDED = Symbol("json-redaction-depth-exceeded");
const JSON_DEPTH_EXCEEDED_LINE = JSON.stringify({
  exportRedaction: `line replaced: JSON nested deeper than ${MAX_JSON_REDACTION_DEPTH} levels`,
});
const TEXT_DETECTION_SAMPLE_BYTES = 64 * 1024;
const EMPTY_BOM = Buffer.alloc(0);

type SupportedTextEncoding = "utf-8" | "utf-16le" | "utf-16be";

interface TextFileEncodingInfo {
  encoding: SupportedTextEncoding;
  bomLength: number;
  bomBytes: Buffer;
}

interface TextDecodingScore {
  preferredCharRatio: number;
  invalidCharRatio: number;
}

function redactValue(rawValue: string, quoteBareValue = false): string {
  const leadingSpaces = rawValue.match(/^\s*/)?.[0] ?? "";
  const trailingSpaces = rawValue.match(/\s*$/)?.[0] ?? "";
  const core = rawValue.trim();
  // Bare values (numbers, booleans, null) under JSON keys (double-quoted) become quoted placeholders, keeping the line valid JSON.
  const quote =
    core.startsWith('"') && core.endsWith('"')
      ? '"'
      : core.startsWith("'") && core.endsWith("'")
        ? "'"
        : quoteBareValue
          ? '"'
          : "";
  const redacted = quote ? `${quote}${REDACTED_PLACEHOLDER}${quote}` : REDACTED_PLACEHOLDER;
  return `${leadingSpaces}${redacted}${trailingSpaces}`;
}

function redactHeaderValue(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (/^bearer\s+/i.test(trimmed)) {
    return trimmed.replace(/^bearer\s+.+$/i, `Bearer ${REDACTED_PLACEHOLDER}`);
  }
  return REDACTED_PLACEHOLDER;
}

function redactConnectionStringCredentials(rawContent: string): string {
  // postgres://admin:secret@host → postgres://***REDACTED***:***REDACTED***@host
  return rawContent.replace(
    CONNECTION_STRING_CREDENTIALS_REGEX,
    (_match, scheme: string) => `${scheme}${REDACTED_PLACEHOLDER}:${REDACTED_PLACEHOLDER}@`,
  );
}

/** From the opening bracket, find the end position (after the closing bracket) by string-aware bracket matching; returns -1 when unmatched within the line. */
function findBracketedValueEnd(content: string, start: number): number {
  let depth = 0;
  let stringQuote = "";
  for (let index = start; index < content.length; index += 1) {
    const char = content[index];
    if (char === "\n" || char === "\r") return -1;
    if (stringQuote) {
      if (char === "\\") index += 1;
      else if (char === stringQuote) stringQuote = "";
      continue;
    }
    if (char === '"' || char === "'") stringQuote = char;
    else if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

/**
 * Sensitive values of the text form `"key": value`. Object/array values cannot be judged by the first field alone: when an inner key name is not sensitive
 * (`{"token":{"value":"..."}}`), the credential would export verbatim, so replace the whole section by bracket matching with a quoted placeholder;
 * unmatched within the line (truncated JSON) replaces to end of line. A line with only an opening bracket and nothing after is the start of multi-line formatted JSON
 * (config.json) and stays as-is; later lines still redact line by line by key name, without breaking the file structure.
 */
function redactJsonStyleValues(content: string): string {
  const pattern = JSON_STYLE_SENSITIVE_VALUE_REGEX;
  pattern.lastIndex = 0;
  let output = "";
  let cursor = 0;
  for (let match = pattern.exec(content); match; match = pattern.exec(content)) {
    // All four capture groups are required in the regex; the defaults only satisfy noUncheckedIndexedAccess.
    const [whole, quote = '"', keyName = "", , rawValue = ""] = match;
    if (!isSensitiveKeyName(keyName)) continue;
    const valueStart = match.index + whole.length - rawValue.length;
    let valueEnd = valueStart + rawValue.length;
    let replacement: string;
    if (rawValue === "{" || rawValue === "[") {
      const bracketEnd = findBracketedValueEnd(content, valueStart);
      if (bracketEnd === -1) {
        const lineBreak = content.slice(valueStart).search(/[\r\n]/);
        const lineEnd = lineBreak === -1 ? content.length : valueStart + lineBreak;
        if (content.slice(valueStart + 1, lineEnd).trim() === "") continue;
        valueEnd = lineEnd;
      } else {
        valueEnd = bracketEnd;
      }
      replacement = `${quote}${REDACTED_PLACEHOLDER}${quote}`;
    } else {
      replacement = redactValue(rawValue, quote === '"');
    }
    output += content.slice(cursor, valueStart) + replacement;
    cursor = valueEnd;
    pattern.lastIndex = valueEnd;
  }
  pattern.lastIndex = 0;
  return output + content.slice(cursor);
}

function sanitizeSensitiveLogContent(rawContent: string): string {
  // Export logs must not copy files verbatim: tokens/apiKeys in user config and protocol logs would be carried out.
  // Online troubleshooting needs "file structure and context preserved", but secret bodies must not leak;
  // redact common sensitive values uniformly at export time here, keeping fields and log lines intact so issues can still be located.
  // Key names are no longer a hardcoded blacklist but "sensitive key-name families + substring wildcards + whitelist exceptions" (isSensitiveKeyName),
  // layered with value-shape connection-string redaction, covering custom-named secrets like database connection strings.
  return redactJsonStyleValues(redactConnectionStringCredentials(rawContent))
    .replace(
      ASSIGNMENT_STYLE_SENSITIVE_VALUE_REGEX,
      (match, prefix: string, keyName: string, separator: string, rawValue: string) =>
        isSensitiveKeyName(keyName)
          ? `${prefix}${keyName}${separator}${redactValue(rawValue)}`
          : match,
    )
    .replace(
      HEADER_STYLE_SENSITIVE_VALUE_REGEX,
      (match, prefix: string, headerName: string, separator: string, rawValue: string) =>
        isSensitiveKeyName(headerName)
          ? `${prefix}${headerName}${separator}${redactHeaderValue(rawValue)}`
          : match,
    )
    .replace(BEARER_TOKEN_REGEX, `$1${REDACTED_PLACEHOLDER}`)
    .replace(QUERY_TOKEN_REGEX, `$1${REDACTED_PLACEHOLDER}`);
}

interface JsonRedactionState {
  changed: boolean;
}

type JsonRedactionResult =
  | { kind: "invalid" }
  | { kind: "unchanged" }
  | { kind: "changed"; text: string };

// TS 6's lib does not yet declare JSON.rawJSON / JSON.isRawJSON; Electron 44 (V8 15) already supports them.
const RAW_JSON = JSON as unknown as {
  rawJSON?: (text: string) => unknown;
  isRawJSON?: (value: unknown) => boolean;
};

function isRawJsonNumber(value: unknown): boolean {
  return RAW_JSON.isRawJSON?.(value) === true;
}

/**
 * When rewriting a line, numbers write back as their original literals: integers beyond 2^53 (request ids, nanosecond timestamps) and spellings like `1.50`
 * get rewritten by a Number round trip. Only numbers that would change across the round trip are wrapped; the rest stay plain numbers.
 */
function parseJsonPreservingNumbers(text: string): unknown {
  const rawJSON = RAW_JSON.rawJSON;
  if (!rawJSON) return JSON.parse(text) as unknown;
  return JSON.parse(text, (_key, value: unknown, context?: { source?: string }) =>
    typeof value === "number" && context?.source !== undefined && String(value) !== context.source
      ? rawJSON(context.source)
      : value,
  ) as unknown;
}

/**
 * Parse and redact a piece of JSON text. First judge with plain JSON.parse whether a change is needed; only when a change is needed does it
 * re-parse by original number literals and write back - unhit lines pay no reviver cost and are not re-serialized.
 */
function redactJsonText(text: string, depth: number): JsonRedactionResult {
  const parsed = parseJsonLine(text);
  if (parsed === undefined) return { kind: "invalid" };
  const probe: JsonRedactionState = { changed: false };
  redactJsonValue(parsed.value, false, probe, depth);
  if (!probe.changed) return { kind: "unchanged" };
  const state: JsonRedactionState = { changed: false };
  const redacted = redactJsonValue(parseJsonPreservingNumbers(text), false, state, depth);
  return { kind: "changed", text: JSON.stringify(redacted) };
}

function redactJsonStringValue(value: string, state: JsonRedactionState, depth: number): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    // JSON embedded in strings (request bodies, tool arguments) recurses structurally, or an inner api_key would slip through as plain text.
    // Nested JSON shares the depth budget with the outer layer, so string-inside-string nesting cannot bypass the cap.
    const nested = redactJsonText(trimmed, depth + 1);
    if (nested.kind === "unchanged") return value;
    if (nested.kind === "changed") {
      state.changed = true;
      return nested.text;
    }
  }
  const sanitized = sanitizeSensitiveLogContent(value);
  if (sanitized !== value) state.changed = true;
  return sanitized;
}

/**
 * Object keys can also be credentials: when a connection string, a URL with a token, or `Bearer ...` appears as a key, redact by value shape, then write back.
 * Two keys may redact to the same thing, so a sequence number avoids the later write overwriting the earlier.
 *
 * `nextSuffix` records per object which sequence number each redaction result tries next: keys under a sensitive parent field all redact to the same placeholder,
 * and retrying from ` (2)` for every key would be O(n^2) - a line with a few thousand keys would block the main process for a long time. Tried candidates are all occupied,
 * and occupation only grows (the result object only gains keys, the original never changes), so continuing from where the last try stopped gives exactly the same result as trying each from scratch.
 */
function redactJsonObjectKey(
  key: string,
  source: object,
  result: Record<string, unknown>,
  nextSuffix: Map<string, number>,
  state: JsonRedactionState,
  sensitive: boolean,
): string {
  let sanitized: string;
  if (sensitive) {
    // Keys under a sensitive parent field may themselves be credentials (a token-keyed map like `{"token":{"tok_...":{...}}}`),
    // and cannot be expected to carry a recognizable shape like a connection string, URL or Bearer: like values, replace them wholesale with the placeholder, with a sequence number for duplicates.
    sanitized = REDACTED_PLACEHOLDER;
  } else {
    // The vast majority of keys are identifiers: every text rule requires one of `://`, `=`, `:`, space, `?`, `&` or a quote, so a pure identifier
    // cannot hit any of them - skip it rather than running every regex on every key (in a local 100k-line log this step took the bulk of the added time).
    if (!/[^\w.$-]/.test(key)) return key;
    sanitized = sanitizeSensitiveLogContent(key);
    if (sanitized === key) return key;
  }
  state.changed = true;
  // Sequence number 1 means the suffix-free original result.
  let index = nextSuffix.get(sanitized) ?? 1;
  let candidate = index === 1 ? sanitized : `${sanitized} (${index})`;
  while (Object.hasOwn(result, candidate) || Object.hasOwn(source, candidate)) {
    index += 1;
    candidate = `${sanitized} (${index})`;
  }
  nextSuffix.set(sanitized, index + 1);
  return candidate;
}

function redactJsonValue(
  value: unknown,
  sensitive: boolean,
  state: JsonRedactionState,
  depth = 0,
): unknown {
  if (depth > MAX_JSON_REDACTION_DEPTH) throw JSON_DEPTH_EXCEEDED;
  if (typeof value === "string") {
    if (sensitive) {
      state.changed = true;
      return REDACTED_PLACEHOLDER;
    }
    return redactJsonStringValue(value, state, depth);
  }
  const isNumber = typeof value === "number" || isRawJsonNumber(value);
  if (isNumber && sensitive) {
    // A number may be the credential itself (a pure-digit password, a PIN): under a sensitive key it becomes a string placeholder, and the line stays valid JSON.
    // Numbers under non-sensitive keys (token counts, durations) stay verbatim; the count keys are spared collateral hits by the whitelist above.
    state.changed = true;
    return REDACTED_PLACEHOLDER;
  }
  if (isNumber) return value;
  if (Array.isArray(value)) {
    return value.map((item) => redactJsonValue(item, sensitive, state, depth + 1));
  }
  if (value !== null && typeof value === "object") {
    // Rebuild with a null-prototype object: writing `__proto__` on a plain {} triggers the prototype setter and that key would vanish from the export.
    const result = Object.create(null) as Record<string, unknown>;
    const nextSuffix = new Map<string, number>();
    for (const [key, item] of Object.entries(value)) {
      // Whether a key name is sensitive is judged by the original key; when the parent field is already sensitive, the key itself is also treated as sensitive.
      const outputKey = redactJsonObjectKey(key, value, result, nextSuffix, state, sensitive);
      result[outputKey] = redactJsonValue(
        item,
        sensitive || isSensitiveKeyName(key),
        state,
        depth + 1,
      );
    }
    return result;
  }
  // Booleans and null have only the three values true/false/null and cannot carry a credential, so even under a sensitive key (an auth switch,
  // token: null meaning unconfigured) they stay verbatim - troubleshooting can still see "whether it is configured".
  return value;
}

function parseJsonLine(line: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(line) as unknown };
  } catch {
    return undefined;
  }
}

/**
 * When a whole line is JSON (model-io / CLI log JSONL), redact structurally then serialize, so every exported line still JSON.parses.
 * Root cause: text regexes editing JSON text directly leave unquoted placeholders, swallow the backslash of `\"` and cut object values in half.
 * Lines that hit nothing sensitive output verbatim; lines that do keep original number literals when rewritten.
 * A line whose top level is a JSON string (`"{\"password\":...}"`) is also handled structurally, or the escaped inner credential would only pass the text rules.
 */
function sanitizeSensitiveJsonLine(line: string): string | undefined {
  const trimmed = line.trim();
  if (!/^[[{"]/.test(trimmed)) return undefined;
  let result: JsonRedactionResult;
  try {
    result = redactJsonText(trimmed, 0);
  } catch (error) {
    // An over-deep line cannot be safely judged layer by layer, so the whole line becomes an explanatory placeholder (still valid JSON); the export continues and the original never enters the archive.
    if (error === JSON_DEPTH_EXCEEDED) return JSON_DEPTH_EXCEEDED_LINE;
    throw error;
  }
  if (result.kind === "invalid") return undefined;
  if (result.kind === "unchanged") return line;
  const leading = line.match(/^\s*/)?.[0] ?? "";
  const trailing = line.match(/\s*$/)?.[0] ?? "";
  return `${leading}${result.text}${trailing}`;
}

function sanitizeSensitiveLogChunk(chunk: string): string {
  return chunk.replace(
    /[^\r\n]+/g,
    (line) => sanitizeSensitiveJsonLine(line) ?? sanitizeSensitiveLogContent(line),
  );
}

function detectUtf16EncodingByNullPattern(sample: Buffer): SupportedTextEncoding | null {
  if (sample.length < 4) {
    return null;
  }

  let evenByteCount = 0;
  let oddByteCount = 0;
  let evenNullCount = 0;
  let oddNullCount = 0;

  for (let index = 0; index < sample.length; index += 1) {
    if (index % 2 === 0) {
      evenByteCount += 1;
      if (sample[index] === 0) {
        evenNullCount += 1;
      }
      continue;
    }

    oddByteCount += 1;
    if (sample[index] === 0) {
      oddNullCount += 1;
    }
  }

  const evenNullRatio = evenNullCount / Math.max(evenByteCount, 1);
  const oddNullRatio = oddNullCount / Math.max(oddByteCount, 1);
  const likelyUtf16Ratio = 0.3;
  const noiseThreshold = 0.1;
  if (oddNullRatio >= likelyUtf16Ratio && evenNullRatio <= noiseThreshold) {
    return "utf-16le";
  }
  if (evenNullRatio >= likelyUtf16Ratio && oddNullRatio <= noiseThreshold) {
    return "utf-16be";
  }
  return null;
}

function isLikelyAsciiTextByte(byteValue: number): boolean {
  return (
    byteValue === 0x09 ||
    byteValue === 0x0a ||
    byteValue === 0x0d ||
    (byteValue >= 0x20 && byteValue <= 0x7e)
  );
}

function isPreferredTextCodePoint(codePoint: number): boolean {
  if (codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d || codePoint === 0x20) {
    return true;
  }
  if (codePoint >= 0x20 && codePoint <= 0x7e) {
    return true;
  }
  if (codePoint >= 0x4e00 && codePoint <= 0x9fff) {
    return true;
  }
  if (codePoint >= 0x3400 && codePoint <= 0x4dbf) {
    return true;
  }
  if (codePoint >= 0x3000 && codePoint <= 0x303f) {
    return true;
  }
  if (codePoint >= 0xff00 && codePoint <= 0xffef) {
    return true;
  }
  if (codePoint >= 0x3040 && codePoint <= 0x30ff) {
    return true;
  }
  if (codePoint >= 0xac00 && codePoint <= 0xd7af) {
    return true;
  }
  return false;
}

function scoreDecodedTextForEncodingDetection(decodedText: string): TextDecodingScore {
  let totalCodePointCount = 0;
  let preferredCodePointCount = 0;
  let invalidCodePointCount = 0;

  for (const character of decodedText) {
    totalCodePointCount += 1;
    const codePoint = character.codePointAt(0) ?? 0;

    if (
      codePoint === 0xfffd ||
      codePoint === 0 ||
      codePoint === 0x7f ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff) ||
      (codePoint <= 0x1f && codePoint !== 0x09 && codePoint !== 0x0a && codePoint !== 0x0d)
    ) {
      invalidCodePointCount += 1;
      continue;
    }
    if (isPreferredTextCodePoint(codePoint)) {
      preferredCodePointCount += 1;
    }
  }

  const denominator = Math.max(totalCodePointCount, 1);
  return {
    preferredCharRatio: preferredCodePointCount / denominator,
    invalidCharRatio: invalidCodePointCount / denominator,
  };
}

function detectUtf16EncodingByDecodedTextScore(sample: Buffer): SupportedTextEncoding | null {
  if (sample.length < 4) {
    return null;
  }

  const normalizedSampleLength = sample.length - (sample.length % 2);
  if (normalizedSampleLength < 4) {
    return null;
  }
  const normalizedSample = sample.subarray(0, normalizedSampleLength);

  const utf16LeScore = scoreDecodedTextForEncodingDetection(
    new TextDecoder("utf-16le").decode(normalizedSample),
  );
  const utf16BeScore = scoreDecodedTextForEncodingDetection(
    new TextDecoder("utf-16be").decode(normalizedSample),
  );

  const minimumPreferredCharRatio = 0.55;
  const maximumInvalidCharRatio = 0.2;
  const minimumPreferredCharRatioGap = 0.08;

  const utf16LeQualified =
    utf16LeScore.preferredCharRatio >= minimumPreferredCharRatio &&
    utf16LeScore.invalidCharRatio <= maximumInvalidCharRatio;
  const utf16BeQualified =
    utf16BeScore.preferredCharRatio >= minimumPreferredCharRatio &&
    utf16BeScore.invalidCharRatio <= maximumInvalidCharRatio;

  if (utf16LeQualified && !utf16BeQualified) {
    return "utf-16le";
  }
  if (utf16BeQualified && !utf16LeQualified) {
    return "utf-16be";
  }
  if (!utf16LeQualified && !utf16BeQualified) {
    return null;
  }

  const preferredRatioGap = Math.abs(
    utf16LeScore.preferredCharRatio - utf16BeScore.preferredCharRatio,
  );
  if (preferredRatioGap >= minimumPreferredCharRatioGap) {
    return utf16LeScore.preferredCharRatio > utf16BeScore.preferredCharRatio
      ? "utf-16le"
      : "utf-16be";
  }

  return utf16LeScore.invalidCharRatio <= utf16BeScore.invalidCharRatio ? "utf-16le" : "utf-16be";
}

function isValidUtf8Sample(sample: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(sample);
    return true;
  } catch {
    return false;
  }
}

function detectUtf16EncodingByAsciiPairPattern(sample: Buffer): SupportedTextEncoding | null {
  if (sample.length < 4) {
    return null;
  }

  let utf16LeRunLength = 0;
  let utf16BeRunLength = 0;
  let utf16LeAsciiRunScore = 0;
  let utf16BeAsciiRunScore = 0;

  // In CJK text a single code unit's low byte can happen to be 0 (e.g. U+4E00),
  // and directly counting `0x00 + ASCII` pairs would misjudge this scattered noise as the other byte order.
  // Count "consecutive ASCII-zero-byte runs" instead, treating only whole runs of English tokens (api keys/headers) as a valid signal.
  const flushRunScore = (runLength: number): number => (runLength >= 3 ? runLength : 0);

  for (let index = 0; index + 1 < sample.length; index += 2) {
    const leftByte = sample[index] ?? 0;
    const rightByte = sample[index + 1] ?? 0;

    if (rightByte === 0 && isLikelyAsciiTextByte(leftByte)) {
      utf16LeRunLength += 1;
      utf16BeAsciiRunScore += flushRunScore(utf16BeRunLength);
      utf16BeRunLength = 0;
      continue;
    }
    if (leftByte === 0 && isLikelyAsciiTextByte(rightByte)) {
      utf16BeRunLength += 1;
      utf16LeAsciiRunScore += flushRunScore(utf16LeRunLength);
      utf16LeRunLength = 0;
      continue;
    }

    utf16LeAsciiRunScore += flushRunScore(utf16LeRunLength);
    utf16BeAsciiRunScore += flushRunScore(utf16BeRunLength);
    utf16LeRunLength = 0;
    utf16BeRunLength = 0;
  }

  utf16LeAsciiRunScore += flushRunScore(utf16LeRunLength);
  utf16BeAsciiRunScore += flushRunScore(utf16BeRunLength);

  const minimumAsciiRunScore = 6;
  const dominanceRatio = 1.5;
  if (
    utf16LeAsciiRunScore >= minimumAsciiRunScore &&
    utf16LeAsciiRunScore >= utf16BeAsciiRunScore * dominanceRatio
  ) {
    return "utf-16le";
  }
  if (
    utf16BeAsciiRunScore >= minimumAsciiRunScore &&
    utf16BeAsciiRunScore >= utf16LeAsciiRunScore * dominanceRatio
  ) {
    return "utf-16be";
  }
  return null;
}

function detectTextFileEncoding(sample: Buffer): TextFileEncodingInfo | null {
  if (sample.length === 0) {
    return { encoding: "utf-8", bomLength: 0, bomBytes: EMPTY_BOM };
  }

  if (sample.length >= 3 && sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf) {
    return {
      encoding: "utf-8",
      bomLength: 3,
      bomBytes: Buffer.from([0xef, 0xbb, 0xbf]),
    };
  }

  if (sample.length >= 2 && sample[0] === 0xff && sample[1] === 0xfe) {
    return {
      encoding: "utf-16le",
      bomLength: 2,
      bomBytes: Buffer.from([0xff, 0xfe]),
    };
  }
  if (sample.length >= 2 && sample[0] === 0xfe && sample[1] === 0xff) {
    return {
      encoding: "utf-16be",
      bomLength: 2,
      bomBytes: Buffer.from([0xfe, 0xff]),
    };
  }

  if (!sample.includes(0) && isValidUtf8Sample(sample)) {
    return { encoding: "utf-8", bomLength: 0, bomBytes: EMPTY_BOM };
  }

  // CJK-heavy UTF-16 text without BOM can have a very low null-byte ratio,
  // so null-ratio alone would misjudge it as "non-text" and copy it verbatim, leaving sensitive fields unredacted.
  // Add an "ASCII-zero-byte pair" fallback detection here (e.g. `OPENAI_API_KEY=\r\n`), covering mixed-text scenarios in real logs.
  const utf16Encoding =
    detectUtf16EncodingByAsciiPairPattern(sample) ??
    detectUtf16EncodingByNullPattern(sample) ??
    detectUtf16EncodingByDecodedTextScore(sample);
  if (!utf16Encoding) {
    // UTF-16 text with no BOM and no null bytes shows up often in pure CJK content.
    // Such samples fail a UTF-8 fatal decode; treating them as UTF-8 would produce mojibake and miss sensitive-field matches.
    // Fallback policy: valid UTF-8 is treated as UTF-8; only invalid UTF-8 that also cannot be recognized as UTF-16 counts as binary.
    if (isValidUtf8Sample(sample)) {
      return { encoding: "utf-8", bomLength: 0, bomBytes: EMPTY_BOM };
    }
    return null;
  }
  return { encoding: utf16Encoding, bomLength: 0, bomBytes: EMPTY_BOM };
}

async function readFileSample(
  absolutePath: string,
  sampleBytes = TEXT_DETECTION_SAMPLE_BYTES,
): Promise<Buffer> {
  const fileHandle = await open(absolutePath, "r");
  try {
    const buffer = Buffer.alloc(sampleBytes);
    const { bytesRead } = await fileHandle.read(buffer, 0, sampleBytes, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await fileHandle.close();
  }
}

function encodeTextWithEncoding(text: string, encoding: SupportedTextEncoding): Buffer {
  if (encoding === "utf-8") {
    return Buffer.from(text, "utf-8");
  }
  if (encoding === "utf-16le") {
    return Buffer.from(text, "utf16le");
  }
  const encodedBuffer = Buffer.from(text, "utf16le");
  encodedBuffer.swap16();
  return encodedBuffer;
}

function splitByCompleteLine(content: string): {
  completeChunk: string;
  pendingChunk: string;
} {
  const lastLineFeedIndex = content.lastIndexOf("\n");
  if (lastLineFeedIndex >= 0) {
    return {
      completeChunk: content.slice(0, lastLineFeedIndex + 1),
      pendingChunk: content.slice(lastLineFeedIndex + 1),
    };
  }

  const lastCarriageReturnIndex = content.lastIndexOf("\r");
  if (lastCarriageReturnIndex >= 0 && lastCarriageReturnIndex < content.length - 1) {
    return {
      completeChunk: content.slice(0, lastCarriageReturnIndex + 1),
      pendingChunk: content.slice(lastCarriageReturnIndex + 1),
    };
  }

  return { completeChunk: "", pendingChunk: content };
}

function createSensitiveContentSanitizerTransform(encoding: SupportedTextEncoding): Transform {
  const decoder = new TextDecoder(encoding);
  let pendingChunk = "";

  return new Transform({
    transform(chunk, _chunkEncoding, callback) {
      try {
        const rawChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const decodedChunk = decoder.decode(rawChunk, { stream: true });
        const mergedChunk = `${pendingChunk}${decodedChunk}`;
        const { completeChunk, pendingChunk: nextPendingChunk } = splitByCompleteLine(mergedChunk);
        pendingChunk = nextPendingChunk;

        if (completeChunk.length === 0) {
          callback();
          return;
        }
        const sanitizedChunk = sanitizeSensitiveLogChunk(completeChunk);
        callback(null, encodeTextWithEncoding(sanitizedChunk, encoding));
      } catch (error) {
        callback(error as Error);
      }
    },
    flush(callback) {
      try {
        const remainingContent = `${pendingChunk}${decoder.decode()}`;
        if (remainingContent.length === 0) {
          callback();
          return;
        }
        const sanitizedChunk = sanitizeSensitiveLogChunk(remainingContent);
        callback(null, encodeTextWithEncoding(sanitizedChunk, encoding));
      } catch (error) {
        callback(error as Error);
      }
    },
  });
}

async function sanitizeTextLogFileToDestination(
  sourcePath: string,
  destinationPath: string,
  encodingInfo: TextFileEncodingInfo,
): Promise<void> {
  const readStream = createReadStream(sourcePath, {
    start: encodingInfo.bomLength,
  });
  const writeStream = createWriteStream(destinationPath);

  if (encodingInfo.bomLength > 0) {
    writeStream.write(encodingInfo.bomBytes);
  }

  await pipeline(
    readStream,
    createSensitiveContentSanitizerTransform(encodingInfo.encoding),
    writeStream,
  );
}

function isExcludedCachePath(relativePath: string): boolean {
  const normalizedRelativePath = normalizeArchivePath(relativePath);
  return (
    normalizedRelativePath === "Library/Caches" ||
    normalizedRelativePath.startsWith("Library/Caches/")
  );
}

function isRetiredAcpRuntimePath(relativePath: string): boolean {
  const normalizedRelativePath = normalizeArchivePath(relativePath);
  return RETIRED_ACP_RUNTIME_ARCHIVE_PATHS.some(
    (archivePath) =>
      normalizedRelativePath === archivePath ||
      normalizedRelativePath.startsWith(`${archivePath}/`),
  );
}

function isHighVolumeRuntimeArchivePath(relativePath: string): boolean {
  const normalizedRelativePath = normalizeArchivePath(relativePath);
  return HIGH_VOLUME_RUNTIME_ARCHIVE_PATHS.some(
    (archivePath) =>
      normalizedRelativePath === archivePath ||
      normalizedRelativePath.startsWith(`${archivePath}/`),
  );
}

function isDocshotArchivePath(relativePath: string): boolean {
  const normalizedRelativePath = normalizeArchivePath(relativePath);
  const firstSegment = normalizedRelativePath.split("/")[0] ?? "";
  if (DOCSHOT_ARCHIVE_PATHS.includes(firstSegment as (typeof DOCSHOT_ARCHIVE_PATHS)[number])) {
    return true;
  }
  return DOCSHOT_ARCHIVE_PATH_PREFIXES.some((prefix) => firstSegment.startsWith(prefix));
}

function isNonLogStateArchivePath(relativePath: string): boolean {
  const normalizedRelativePath = normalizeArchivePath(relativePath);
  return NON_LOG_STATE_ARCHIVE_PATHS.some(
    (archivePath) =>
      normalizedRelativePath === archivePath ||
      normalizedRelativePath.startsWith(`${archivePath}/`),
  );
}

function isSensitiveCredentialArchivePath(relativePath: string): boolean {
  const normalizedRelativePath = normalizeArchivePath(relativePath).toLowerCase();
  const fileName = normalizedRelativePath.split("/").at(-1) ?? "";
  return SENSITIVE_CREDENTIAL_ARCHIVE_FILE_NAMES.has(fileName);
}

function isExcludedDirectoryArchivePath(relativePath: string): boolean {
  const normalizedRelativePath = normalizeArchivePath(relativePath).toLowerCase();
  return normalizedRelativePath
    .split("/")
    .some((segment) => EXCLUDED_ARCHIVE_DIRECTORY_NAMES.has(segment));
}

function isExcludedRelativePath(relativePath: string): boolean {
  const normalizedRelativePath = normalizeArchivePath(relativePath);
  // Full log export used to only redact contents, still putting the credentials.json file itself into the package.
  // A credential store file is not a troubleshooting log, and different providers may reuse the same filename; so it is skipped by filename at the collection-list stage.
  if (isSensitiveCredentialArchivePath(normalizedRelativePath)) {
    return true;
  }
  // The debug directory is usually high-frequency model/runtime traces, not material for a log package the user wants to deliver.
  // Explicitly collecting ~/.spark/cli/debug used to carry such context into manual exports and feedback full logs; skip it uniformly by directory segment here.
  if (isExcludedDirectoryArchivePath(normalizedRelativePath)) {
    return true;
  }
  if (isNonLogStateArchivePath(normalizedRelativePath)) {
    return true;
  }
  // ~/.spark/v2/dev holds high-frequency protocol streams like stdio-traffic, accumulating to GB scale on real machines.
  // Far beyond the feedback attachment size limit, it must not be carried out with the diagnostic package.
  if (isHighVolumeRuntimeArchivePath(normalizedRelativePath)) {
    return true;
  }
  // The docshot history backup and asset directories can reach GB scale,
  // and are not diagnostic logs user feedback needs.
  if (isDocshotArchivePath(normalizedRelativePath)) {
    return true;
  }
  // The ACP runtime directory is retired, and old user data may still hold hundreds of MB of captures and old auth files.
  // Current runtime config has migrated to agent-config; continuing to export these old directories would leave the export unresponsive for a long time and might carry out old proxy certificate private keys.
  if (isRetiredAcpRuntimePath(normalizedRelativePath)) {
    return true;
  }
  // Library/Caches is runtime cache, not a troubleshooting log; exporting it only inflates the log package.
  if (isExcludedCachePath(normalizedRelativePath)) {
    return true;
  }

  return ZIP_EXCLUDE_REGEXES.some((pattern) => pattern.test(normalizedRelativePath));
}

function shouldApplyLogExportRetention(archivePath: string): boolean {
  const normalizedArchivePath = normalizeArchivePath(archivePath);
  if (
    normalizedArchivePath.startsWith("logs/") ||
    normalizedArchivePath.startsWith(".spark/cli/log/")
  ) {
    return true;
  }

  return false;
}

async function filterRecentLogArchiveFiles(
  files: LogArchiveFileEntry[],
  options: CreateLogArchiveArtifactsOptions = {},
): Promise<LogArchiveFileEntry[]> {
  const lookbackDays = options.lookbackDays ?? DEFAULT_LOG_EXPORT_LOOKBACK_DAYS;
  if (lookbackDays <= 0) {
    return files;
  }

  const now = options.now ?? (() => new Date());
  const cutoffMs = now().getTime() - lookbackDays * MILLISECONDS_PER_DAY;
  const recentFiles: LogArchiveFileEntry[] = [];

  for (const file of files) {
    if (!shouldApplyLogExportRetention(file.archivePath)) {
      recentFiles.push(file);
      continue;
    }

    const fileStats = await stat(file.absolutePath).catch(() => null);
    // Log export used to pack whole directories, and after long runs old diagnostics would inflate the package to hundreds of MB.
    // Keep only the last 3 days by mtime for log-type files "whose scene a time window can reproduce";
    // troubleshooting configs like settings are not filtered, avoiding the loss of configs untouched for long but still shaping current behavior.
    if (fileStats?.isFile() && fileStats.mtimeMs >= cutoffMs) {
      recentFiles.push(file);
    }
  }

  return recentFiles;
}

function createAboutContent(): string {
  const snapshot = createAboutSnapshot({ buildMetadata: readBuildMetadata() });
  return formatAboutDetail(snapshot);
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function logSkippedLogArchiveDirectory(
  absolutePath: string,
  archivePath: string,
  error: unknown,
): void {
  logger.warn("[export-logs] The log folder is not readable and was skipped during the export", {
    absolutePath,
    archivePath,
    error: formatErrorMessage(error),
  });
}

async function walkLogArchiveDirectory(
  absoluteDir: string,
  relativeDir: string,
  visitedDirs: Set<string>,
  files: LogArchiveFileEntry[],
): Promise<void> {
  const resolvedDir = await realpath(absoluteDir).catch(() => absoluteDir);
  if (visitedDirs.has(resolvedDir)) {
    return;
  }
  visitedDirs.add(resolvedDir);

  const dirents = await readdir(absoluteDir, { withFileTypes: true }).catch((error: unknown) => {
    // Log sources under the user directory may include subdirectories permission-restricted by the system or third-party CLIs.
    // When one directory's scandir fails, skip that directory, avoiding a single EACCES interrupting the whole log-package export.
    logSkippedLogArchiveDirectory(absoluteDir, relativeDir, error);
    return null;
  });
  if (!dirents) {
    return;
  }
  dirents.sort((left, right) => left.name.localeCompare(right.name));

  for (const dirent of dirents) {
    const archivePath = relativeDir ? posix.join(relativeDir, dirent.name) : dirent.name;
    if (isExcludedRelativePath(archivePath)) {
      continue;
    }

    const absolutePath = join(absoluteDir, dirent.name);
    if (dirent.isDirectory()) {
      await walkLogArchiveDirectory(absolutePath, archivePath, visitedDirs, files);
      continue;
    }

    if (dirent.isFile()) {
      files.push({ absolutePath, archivePath });
      continue;
    }

    if (!dirent.isSymbolicLink()) {
      continue;
    }

    const targetStats = await stat(absolutePath).catch(() => null);
    if (!targetStats) {
      continue;
    }

    // The log directory contains symlink entries to provider-shared resources.
    // Handle them by target type and dedupe with realpath, avoiding packing the same content repeatedly when following recursively, or even looping forever.
    if (targetStats.isDirectory()) {
      await walkLogArchiveDirectory(absolutePath, archivePath, visitedDirs, files);
      continue;
    }

    if (targetStats.isFile()) {
      files.push({ absolutePath, archivePath });
    }
  }
}

async function collectLogArchiveFilesFromDirectory(
  absoluteDir: string,
  relativeDir: string,
  visitedDirs: Set<string>,
  files: LogArchiveFileEntry[],
): Promise<void> {
  const directoryStats = await stat(absoluteDir).catch(() => null);
  if (!directoryStats?.isDirectory()) {
    return;
  }

  await walkLogArchiveDirectory(absoluteDir, relativeDir, visitedDirs, files);
}

/**
 * Collect a single directory level by filename whitelist, without recursing. For run directories where "diagnostic files sit next to credentials":
 * recursive collection would carry secrets like .tokens into a log package the user will forward, while the EXCLUDED list is
 * after-the-fact patching and inherently lags. A whitelist denies by default - whatever appears in the directory later never leaks along.
 */
async function collectLogArchiveFilesByName(
  absoluteDir: string,
  relativeDir: string,
  isCollectableFileName: (fileName: string) => boolean,
  files: LogArchiveFileEntry[],
): Promise<void> {
  const dirents = await readdir(absoluteDir, { withFileTypes: true }).catch(() => null);
  if (!dirents) {
    return;
  }
  dirents.sort((left, right) => left.name.localeCompare(right.name));
  for (const dirent of dirents) {
    if (!dirent.isFile() || !isCollectableFileName(dirent.name)) {
      continue;
    }
    await collectLogArchiveFile(
      join(absoluteDir, dirent.name),
      posix.join(relativeDir, dirent.name),
      files,
    );
  }
}

async function collectLogArchiveFile(
  absolutePath: string,
  archivePath: string,
  files: LogArchiveFileEntry[],
): Promise<void> {
  if (isExcludedRelativePath(archivePath)) {
    return;
  }
  const fileStats = await stat(absolutePath).catch(() => null);
  if (!fileStats?.isFile()) {
    return;
  }
  files.push({ absolutePath, archivePath });
}

export async function collectLogArchiveFiles(sourceDir: string): Promise<LogArchiveFileEntry[]> {
  const files: LogArchiveFileEntry[] = [];
  const visitedDirs = new Set<string>();
  await collectLogArchiveFilesFromDirectory(sourceDir, "", visitedDirs, files);
  files.sort((left, right) => left.archivePath.localeCompare(right.archivePath));
  return files;
}

export async function createLogArchiveArtifacts(
  sourceDir: string,
  options: CreateLogArchiveArtifactsOptions = {},
): Promise<LogArchiveArtifacts> {
  const files: LogArchiveFileEntry[] = [];
  const visitedDirs = new Set<string>();

  await collectLogArchiveFilesFromDirectory(sourceDir, "", visitedDirs, files);

  const sparkCliLogDir = getSparkCliLogDir();
  // GLM / zcode-cli run logs are written to ~/.spark/cli/log, not under the app's main data directory ~/.spark/v2.
  // If log export only scanned v2, locating agent CLI startup, protocol or crash problems would lack the most critical native-side logs.
  await collectLogArchiveFilesFromDirectory(
    sparkCliLogDir,
    posix.join(".spark", "cli", "log"),
    visitedDirs,
    files,
  );

  const sparkCliDir = getSparkCliDir();
  await collectLogArchiveFilesByName(
    join(sparkCliDir, CLI_MEMORY_DIAGNOSTIC_DIRECTORY),
    posix.join(".spark", "cli", CLI_MEMORY_DIAGNOSTIC_DIRECTORY),
    (name) => CLI_MEMORY_FILE_PATTERN.test(name),
    files,
  );
  // Troubleshooting agent CLI problems also needs its run config and model IO traces.
  // config.json is the currently effective config; rollout is the model-io call trace,
  // and neither sits under ~/.spark/cli/log, so both need extra collection to fully reconstruct the scene.
  await collectLogArchiveFile(
    join(sparkCliDir, "config.json"),
    posix.join(".spark", "cli", "config.json"),
    files,
  );
  await collectLogArchiveFilesFromDirectory(
    join(sparkCliDir, "rollout"),
    posix.join(".spark", "cli", "rollout"),
    visitedDirs,
    files,
  );

  // The Computer Use Helper's structured diagnostics must enter the log package: otherwise in a feedback package
  // grep "background keyboard begin rejected" hits 0,
  // because the Helper is launched by LaunchServices with stderr discarded by the system, and it tees diagnostics to
  // ~/.spark/computer-use/run/<socket>.exit.log - neither under app data nor under ~/.spark/cli.
  // The same directory holds .tokens broker credentials, so a filename whitelist collects only *.exit.log without recursing that directory.
  await collectLogArchiveFilesByName(
    getCuaHelperRunDir(),
    posix.join(".spark", "computer-use", "run"),
    isCuaHelperDiagnosticFileName,
    files,
  );

  const recentFiles = await filterRecentLogArchiveFiles(files, options);
  recentFiles.sort((left, right) => left.archivePath.localeCompare(right.archivePath));

  return {
    files: recentFiles,
    aboutContent: createAboutContent(),
  };
}

async function copyLogArchiveFilesToDirectory(
  outputPath: string,
  files: LogArchiveFileEntry[],
): Promise<LogArchiveSkippedFileEntry[]> {
  const skippedFiles: LogArchiveSkippedFileEntry[] = [];

  for (const file of files) {
    const destinationPath = join(outputPath, ...file.archivePath.split("/"));
    await mkdir(dirname(destinationPath), { recursive: true });

    const sourceStats = await stat(file.absolutePath).catch((error: unknown) => {
      skippedFiles.push({
        absolutePath: file.absolutePath,
        archivePath: file.archivePath,
        error: formatErrorMessage(error),
      });
      return null;
    });
    if (!sourceStats?.isFile()) {
      continue;
    }

    const sourceReadable = await access(file.absolutePath, constants.R_OK)
      .then(() => true)
      .catch((error: unknown) => {
        skippedFiles.push({
          absolutePath: file.absolutePath,
          archivePath: file.archivePath,
          error: formatErrorMessage(error),
        });
        return false;
      });
    if (!sourceReadable) {
      continue;
    }

    try {
      // Switch to "sampled encoding detection + streaming redaction" here, avoiding the big-file memory peak of a full readFile.
      // Also support UTF-16 text explicitly (common forms with and without BOM), preventing it being misjudged as binary and leaking sensitive fields verbatim.
      const sourceSample = await readFileSample(file.absolutePath);
      const textEncodingInfo = detectTextFileEncoding(sourceSample);
      if (!textEncodingInfo) {
        await copyFile(file.absolutePath, destinationPath);
      } else {
        await sanitizeTextLogFileToDestination(
          file.absolutePath,
          destinationPath,
          textEncodingInfo,
        );
      }
    } catch (error) {
      const sourceStatsAfterFailure = await stat(file.absolutePath).catch(() => null);
      const sourceReadableAfterFailure = sourceStatsAfterFailure?.isFile()
        ? await access(file.absolutePath, constants.R_OK)
            .then(() => true)
            .catch(() => false)
        : false;
      // telemetry/agent log files may be rotated, deleted or re-permissioned in the background after "the to-export list is scanned",
      // and symlink targets may also die within that window. Re-check the source file's readability after a copy failure;
      // if the source is already unreadable, treat it as a bad file and skip it, avoiding one ENOENT/EACCES failing the whole export.
      if (!sourceReadableAfterFailure) {
        skippedFiles.push({
          absolutePath: file.absolutePath,
          archivePath: file.archivePath,
          error: formatErrorMessage(error),
        });
        continue;
      }
      throw error;
    }
  }

  return skippedFiles;
}

function logSkippedLogArchiveFiles(skippedFiles: LogArchiveSkippedFileEntry[]): void {
  if (skippedFiles.length === 0) {
    return;
  }

  logger.warn("[export-logs] An unreadable log file was found and skipped during the export", {
    skippedCount: skippedFiles.length,
    skippedFiles: skippedFiles.slice(0, 10),
  });
}

export async function writeLogArchiveZip(
  outputPath: string,
  artifacts: LogArchiveArtifacts,
  options: WriteLogArchiveZipOptions = {},
): Promise<void> {
  const stageRootDir = options.stageRootDir ?? getDefaultExportLogStageDir();
  await mkdir(stageRootDir, { recursive: true });
  const stagingDir = await mkdtemp(join(stageRootDir, "stage-"));
  try {
    // yazl.addFile internally runs fs.stat/createReadStream on the source path again.
    // For symlink targets or telemetry files being rotated, that step can still throw asynchronously and fire an unlistened error event.
    // Stably copy readable files into a temp directory first, then zip from there, so the zip stage faces only regular files under our own control.
    await writeLogArchiveDirectory(stagingDir, artifacts);

    const zipFile = new ZipFile();
    const stageFiles = await collectLogArchiveFiles(stagingDir);
    const outputStream = createWriteStream(outputPath);
    zipFile.once("error", (error) => {
      outputStream.destroy(error instanceof Error ? error : new Error(String(error)));
    });

    for (const file of stageFiles) {
      zipFile.addFile(file.absolutePath, file.archivePath);
    }

    const writePromise = pipeline(zipFile.outputStream, outputStream);
    zipFile.end();
    await writePromise;
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function writeLogArchiveDirectory(
  outputPath: string,
  artifacts: LogArchiveArtifacts,
): Promise<void> {
  await mkdir(outputPath, { recursive: true });
  const skippedFiles = await copyLogArchiveFilesToDirectory(outputPath, artifacts.files);
  logSkippedLogArchiveFiles(skippedFiles);

  await writeFile(join(outputPath, "about.txt"), artifacts.aboutContent, "utf-8");
}

export async function createFeedbackLogArchiveFromExportLogs(
  sourceDir: string,
  options: CreateFeedbackLogArchiveFromExportLogsOptions = {},
): Promise<{ path: string; size: number }> {
  return createFeedbackDiagnosticArchive({
    sources: [
      {
        directory: join(getSparkCliDir(), CLI_MEMORY_DIAGNOSTIC_DIRECTORY),
        archivePrefix: ".spark/cli/memory-diagnostics",
        contentPolicy: "cli-memory",
        onlyCurrentDay: false,
      },
      { directory: join(sourceDir, "logs"), archivePrefix: "logs" },
      { directory: getSparkCliLogDir(), archivePrefix: ".spark/cli/log" },
      {
        directory: getSparkCliDir(),
        archivePrefix: ".spark/cli",
        includeFileNames: ["config.json"],
        onlyCurrentDay: false,
        contentPolicy: "cli-config",
      },
      {
        directory: join(getSparkCliDir(), "rollout"),
        archivePrefix: ".spark/cli/rollout",
      },
      {
        directory: getCuaHelperRunDir(),
        archivePrefix: ".spark/computer-use/run",
        exitLogsOnly: true,
      },
    ],
    outputRootDir: options.outputRootDir ?? getDefaultFeedbackLogArchiveDir(),
    now: options.now,
    onProgress: options.onProgress,
  });
}

export async function exportLogs(
  dependencies: ExportLogsDependencies = {},
): Promise<{ success: boolean; path?: string; error?: string }> {
  try {
    const now = dependencies.now ?? (() => new Date());
    const getSourceDir = dependencies.getSparkDataDir ?? getSparkDataDir;
    const buildArtifacts = dependencies.createLogArchiveArtifacts ?? createLogArchiveArtifacts;
    const writeZip = dependencies.writeLogArchiveZip ?? writeLogArchiveZip;
    const writeDirectory = dependencies.writeLogArchiveDirectory ?? writeLogArchiveDirectory;
    const showItemInFolder =
      dependencies.showItemInFolder ??
      (async (path: string) => {
        const { shell } = await import("electron");
        shell.showItemInFolder(path);
      });
    const getStageRootDir = dependencies.getExportLogStageDir ?? getDefaultExportLogStageDir;
    const getOutputRootDir = dependencies.getExportLogDir ?? getDefaultExportLogDir;

    const sourceDir = getSourceDir();
    const timestamp = formatTimestamp(now());
    const exportBaseName = `spark-logs-${timestamp}`;
    const outputRootDir = getOutputRootDir();
    await mkdir(outputRootDir, { recursive: true });
    const outputDir = await mkdtemp(join(outputRootDir, `${exportBaseName}-`));
    const zipPath = join(outputDir, `${exportBaseName}.zip`);
    const directoryPath = join(outputDir, exportBaseName);

    logger.info("[export-logs] Started packing the logs", {
      source: sourceDir,
      zipDest: zipPath,
      directoryDest: directoryPath,
    });
    const artifacts = await buildArtifacts(sourceDir, { now });

    try {
      await writeZip(zipPath, artifacts, { stageRootDir: getStageRootDir() });
      await showItemInFolder(zipPath);

      logger.info("[export-logs] Log export finished", {
        path: zipPath,
        format: "zip",
      });
      return { success: true, path: zipPath };
    } catch (zipError) {
      const zipErrorMessage = zipError instanceof Error ? zipError.message : String(zipError);

      // Windows compression no longer depends on PowerShell/.NET, but archive writing may still be interrupted by external factors like antivirus or disk policy.
      // Fall back to directory export here, guaranteeing the user at least reliably gets the raw logs instead of an outright error.
      logger.warn("[export-logs] The zip export failed, falling back to a folder export", {
        error: zipErrorMessage,
        zipPath,
        fallbackPath: directoryPath,
      });
      await rm(zipPath, { force: true }).catch(() => {});

      try {
        await writeDirectory(directoryPath, artifacts);
      } catch (directoryError) {
        const directoryErrorMessage =
          directoryError instanceof Error ? directoryError.message : String(directoryError);
        throw new Error(`Zip export failed: ${zipErrorMessage}; folder export failed: ${directoryErrorMessage}`);
      }

      await showItemInFolder(directoryPath);
      logger.info("[export-logs] Log export finished", {
        path: directoryPath,
        format: "directory",
      });
      return { success: true, path: directoryPath };
    }
  } catch (err) {
    const message = formatErrorMessage(err);
    logger.error("[export-logs] Log export failed", { error: message });
    return { success: false, error: message };
  }
}
