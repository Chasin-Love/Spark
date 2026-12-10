/* oxlint-disable eslint(max-lines) -- Claude native log parsing needs centralized maintenance of user turns, assistant self-healing, and system warning attribution; splitting would scatter the same log semantics. */
import { stat } from "node:fs/promises";
import type { JsonLineRecord } from "#src/session/claude-native/jsonLineRecord.js";
import { readJsonLinesFile } from "#src/session/claude-native/sessionHistoryJsonl.js";
import { deriveSessionTitle } from "#src/session/sessionTitle.js";
import {
  isObjectRecord,
  readTrimmedString,
} from "#src/session/claude-native/jsonLineRecord.js";
import type { ClaudeNativeImportedSessionSource } from "#src/session/claude-native/claudeNativeImportedSessionTypes.js";

const IDE_OPENED_FILE_TAG_RE = /<ide_opened_file>[\s\S]*?<\/ide_opened_file>/gi;
const COMMAND_TAG_BLOCK_RE =
  /<(?:local-command|command)-[^>]+>[\s\S]*?<\/(?:local-command|command)-[^>]+>/gi;
const COMMAND_DIAGNOSTIC_TAG_RE = /<\/?(?:local-command|command)-[^>]+>/gi;

function toTimestampMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value > 1_000_000_000_000) {
      return Math.trunc(value);
    }
    if (value > 1_000_000_000) {
      return Math.trunc(value * 1000);
    }
    return undefined;
  }

  if (typeof value !== "string") {
    return undefined;
  }

  const normalized = value.trim();
  if (!normalized) {
    return undefined;
  }

  const numericValue = Number(normalized);
  if (Number.isFinite(numericValue)) {
    return toTimestampMs(numericValue);
  }

  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function readEntryTimestamp(entry: JsonLineRecord): number | undefined {
  const message = isObjectRecord(entry.message) ? entry.message : undefined;
  const request = isObjectRecord(entry.request) ? entry.request : undefined;
  const candidates = [
    entry.timestamp,
    entry.createdAt,
    entry.updatedAt,
    entry.created_at,
    entry.updated_at,
    entry.time,
    message?.timestamp,
    message?.createdAt,
    message?.updatedAt,
    request?.timestamp,
  ];

  for (const candidate of candidates) {
    const timestamp = toTimestampMs(candidate);
    if (timestamp !== undefined) {
      return timestamp;
    }
  }

  return undefined;
}

function readEntryWorkspacePath(entry: JsonLineRecord): string | undefined {
  const message = isObjectRecord(entry.message) ? entry.message : undefined;
  const request = isObjectRecord(entry.request) ? entry.request : undefined;
  return (
    readTrimmedString(entry.cwd) ??
    readTrimmedString(message?.cwd) ??
    readTrimmedString(request?.cwd)
  );
}

function readEntryModel(entry: JsonLineRecord): string | undefined {
  const message = isObjectRecord(entry.message) ? entry.message : undefined;
  return readTrimmedString(entry.model) ?? readTrimmedString(message?.model);
}

function isClaudeNativeSidechainEntry(entry: JsonLineRecord): boolean {
  const message = isObjectRecord(entry.message) ? entry.message : undefined;
  const request = isObjectRecord(entry.request) ? entry.request : undefined;
  return entry.isSidechain === true || message?.isSidechain === true || request?.isSidechain === true;
}

export function hasClaudeNativeSidechainMarker(entries: readonly JsonLineRecord[]): boolean {
  return entries.some(isClaudeNativeSidechainEntry);
}

function readAssistantStopReason(entry: JsonLineRecord): string | undefined {
  const message = isObjectRecord(entry.message) ? entry.message : undefined;
  return (
    readTrimmedString(message?.stop_reason) ??
    readTrimmedString(message?.stopReason) ??
    readTrimmedString(entry.stop_reason) ??
    readTrimmedString(entry.stopReason)
  );
}

function isTerminalAssistantStopReason(stopReason: string | undefined): boolean {
  return Boolean(stopReason && stopReason !== "tool_use");
}

function sanitizeClaudeVisibleText(text: string): string {
  return text
    .replace(IDE_OPENED_FILE_TAG_RE, " ")
    .replace(COMMAND_TAG_BLOCK_RE, " ")
    .replace(/\r\n/g, "\n")
    .trim();
}

function sanitizeClaudeDiagnosticText(text: string): string {
  return text.replace(COMMAND_DIAGNOSTIC_TAG_RE, " ").replace(/\r\n/g, "\n").trim();
}

export function stripClaudeNativeSyntheticNoResponsePlaceholderText(text: string): string {
  return text
    .trimEnd()
    .replace(/(?:\n+\s*)?No response requested\.$/u, "")
    .trimEnd();
}

function isClaudeNativeSyntheticPlaceholderEntry(entry: JsonLineRecord): boolean {
  const message = isObjectRecord(entry.message) ? entry.message : undefined;
  // Claude Code also writes SDK-generated control placeholders as assistant,
  // e.g. "No response requested." with model=<synthetic>. Such placeholders have no user-visible value,
  // but an API Error / login error itself is an assistant bubble the user saw in Claude and must be kept on import.
  return (
    readEntryModel(entry) === "<synthetic>" &&
    entry.isApiErrorMessage !== true &&
    message?.isApiErrorMessage !== true
  );
}

function extractTextField(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (!isObjectRecord(value)) {
    return "";
  }

  return readTrimmedString(value.text) ?? readTrimmedString(value.content) ?? "";
}

function extractClaudeUserText(entry: JsonLineRecord): string | null {
  if (entry.type !== "user") {
    return null;
  }

  const message = isObjectRecord(entry.message) ? entry.message : undefined;
  if (entry.isMeta === true || message?.isMeta === true) {
    return null;
  }

  // Key business logic: only the "question text the user actually saw" is extracted here.
  // tool_result / local-command / ide_opened_file content also mixes into Claude native logs,
  // but it is protocol noise or IDE-injected info; writing it directly into a spark task would distort the imported chat history.
  const content =
    message?.content ?? (isObjectRecord(entry.request) ? entry.request.prompt : undefined);
  if (typeof content === "string") {
    const normalized = sanitizeClaudeVisibleText(content);
    return normalized.length > 0 ? normalized : null;
  }

  if (!Array.isArray(content)) {
    return null;
  }

  const parts = content
    .flatMap((item) => {
      if (typeof item === "string") {
        const normalized = sanitizeClaudeVisibleText(item);
        return normalized.length > 0 ? [normalized] : [];
      }
      if (!isObjectRecord(item) || item.type === "tool_result") {
        return [];
      }
      const normalized = sanitizeClaudeVisibleText(extractTextField(item));
      return normalized.length > 0 ? [normalized] : [];
    })
    .filter((part) => part.length > 0);

  return parts.length > 0 ? parts.join("\n\n") : null;
}

function extractClaudeAssistantText(entry: JsonLineRecord): string | null {
  if (entry.type !== "assistant") {
    return null;
  }

  const message = isObjectRecord(entry.message) ? entry.message : undefined;
  if (isClaudeNativeSyntheticPlaceholderEntry(entry)) {
    return null;
  }

  const content = message?.content;
  if (typeof content === "string") {
    const normalized = sanitizeClaudeVisibleText(content);
    return normalized.length > 0 ? normalized : null;
  }

  if (!Array.isArray(content)) {
    return null;
  }

  const parts = content
    .flatMap((item) => {
      if (typeof item === "string") {
        const normalized = sanitizeClaudeVisibleText(item);
        return normalized.length > 0 ? [normalized] : [];
      }
      if (!isObjectRecord(item) || item.type !== "text") {
        return [];
      }
      const normalized = sanitizeClaudeVisibleText(extractTextField(item));
      return normalized.length > 0 ? [normalized] : [];
    })
    .filter((part) => part.length > 0);

  const text = parts.length > 0 ? parts.join("") : "";
  if (!text) {
    return null;
  }
  const visibleText = stripClaudeNativeSyntheticNoResponsePlaceholderText(text);
  return visibleText.length > 0 ? visibleText : null;
}

export function extractClaudeNativeSessionHeadInfo(entries: readonly JsonLineRecord[]): {
  workspacePath?: string;
  previewTitle?: string;
  createdAt?: number;
} {
  let workspacePath: string | undefined;

  for (const entry of entries) {
    const userText = extractClaudeUserText(entry);
    const assistantText = extractClaudeAssistantText(entry);
    // The scan phase must not judge the workspace by the cwd of any header event,
    // because leading records like queue/progress may carry a deeper temporary cwd.
    // Only after the first "truly visible business message" appears may its cwd be taken as the session attribution.
    if (!workspacePath && (userText || assistantText)) {
      workspacePath = readEntryWorkspacePath(entry);
    }
    if (!userText) {
      continue;
    }

    return {
      workspacePath,
      previewTitle: deriveSessionTitle(userText, []),
      createdAt: readEntryTimestamp(entry),
    };
  }

  return { workspacePath };
}

export function parseClaudeNativeSessionRecords(params: {
  records: readonly JsonLineRecord[];
  workspacePath: string;
  sessionId: string;
  sourcePath: string;
  fallbackCreatedAt?: number;
  fallbackUpdatedAt?: number;
}): ClaudeNativeImportedSessionSource {
  const messages: ClaudeNativeImportedSessionSource["messages"] = [];
  let detectedWorkspacePath: string | undefined;
  let firstVisibleUserTimestamp: number | undefined;
  let updatedAt = params.fallbackUpdatedAt;
  let currentTurnIndex = -1;
  let model: string | undefined;
  let pendingAssistantContent = "";
  let pendingAssistantTimestamp: number | undefined;

  const flushPendingAssistant = () => {
    if (!pendingAssistantContent || currentTurnIndex < 0) {
      pendingAssistantContent = "";
      pendingAssistantTimestamp = undefined;
      return;
    }

    // Key business logic: in Claude native logs one assistant answer may be split into multiple events.
    // Here they are aggregated uniformly at the next visible user turn or end of file, so the imported history
    // stays the minimal renderable structure of "one user turn + one assistant turn".
    messages.push({
      role: "assistant",
      content: pendingAssistantContent,
      timestamp: pendingAssistantTimestamp ?? updatedAt ?? Date.now(),
      ...(model ? { model } : {}),
      turnIndex: currentTurnIndex,
    });
    updatedAt = pendingAssistantTimestamp ?? updatedAt;
    pendingAssistantContent = "";
    pendingAssistantTimestamp = undefined;
  };

  for (const entry of params.records) {
    const userText = extractClaudeUserText(entry);
    if (!detectedWorkspacePath && userText) {
      detectedWorkspacePath = readEntryWorkspacePath(entry);
    }
    if (userText) {
      flushPendingAssistant();
      currentTurnIndex += 1;
      const timestamp = readEntryTimestamp(entry) ?? updatedAt ?? Date.now();
      // createdAt must prefer the first visible user message, not the file birthtime.
      // A native jsonl's creation time may only be the file's landing time and cannot stably represent the moment the user really started the session.
      firstVisibleUserTimestamp ??= timestamp;
      updatedAt = timestamp;
      messages.push({
        role: "user",
        content: userText,
        timestamp,
        turnIndex: currentTurnIndex,
      });
      continue;
    }

    const assistantText = extractClaudeAssistantText(entry);
    if (!detectedWorkspacePath && assistantText) {
      detectedWorkspacePath = readEntryWorkspacePath(entry);
    }
    if (!assistantText || currentTurnIndex < 0) {
      continue;
    }

    // synthetic/API error assistants are filtered from the body, but they may also carry
    // model=<synthetic>. The imported snapshot's model must only come from visible model replies, otherwise continuation would treat the
    // SDK placeholder model as a real model in session/load and set_model decisions.
    model ??= readEntryModel(entry);
    pendingAssistantContent += assistantText;
    pendingAssistantTimestamp = readEntryTimestamp(entry) ?? pendingAssistantTimestamp ?? updatedAt;
    updatedAt = pendingAssistantTimestamp ?? updatedAt;
  }

  flushPendingAssistant();

  if (messages.length === 0) {
    throw new Error(
      `[claude-native] Claude native session ${params.sessionId} has no visible messages to import`,
    );
  }

  return {
    provider: "claude",
    sessionId: params.sessionId,
    workspacePath: detectedWorkspacePath ?? params.workspacePath,
    sourcePath: params.sourcePath,
    createdAt: firstVisibleUserTimestamp ?? params.fallbackCreatedAt ?? updatedAt ?? Date.now(),
    updatedAt: updatedAt ?? firstVisibleUserTimestamp ?? params.fallbackCreatedAt ?? Date.now(),
    title: deriveSessionTitle(messages.find((item) => item.role === "user")?.content ?? "", []),
    // Key business logic: provider=claude only means the task was ultimately resumed by Claude,
    // it cannot distinguish a Claude task newly created inside spark from one migrated from native Claude Code history.
    // migrationSource is written separately here so task lists/statistics can reliably identify the migration origin later.
    migrationSource: "claudeCode",
    ...(model ? { model } : {}),
    messages,
  };
}

export interface ClaudeNativeVisibleAssistantTurn {
  turnIndex: number;
  content: string;
  terminal: boolean;
  userTimestamp?: number;
  timestamp?: number;
}

export interface ClaudeNativeUnknownCommandWarning {
  command: string;
  args?: string;
  timestamp?: number;
}

const CLAUDE_NATIVE_PROMPT_MATCH_TOLERANCE_MS = 1_000;
const CLAUDE_NATIVE_UNKNOWN_COMMAND_ARGS_MAX_GAP_MS = 5_000;
const CLAUDE_NATIVE_UNKNOWN_COMMAND_RE = /^Unknown command:\s*(\S+)/iu;
const CLAUDE_NATIVE_UNKNOWN_SKILL_ARGS_RE = /^Args from unknown skill:\s*(.+)$/iu;

function readClaudeNativeTurnMatchTimestamp(
  turn: ClaudeNativeVisibleAssistantTurn,
): number | undefined {
  return turn.userTimestamp ?? turn.timestamp;
}

export function selectClaudeNativeVisibleAssistantTurnAfter(
  turns: readonly ClaudeNativeVisibleAssistantTurn[],
  lowerBoundMs: number,
): ClaudeNativeVisibleAssistantTurn | null {
  const minTimestamp = lowerBoundMs - CLAUDE_NATIVE_PROMPT_MATCH_TOLERANCE_MS;
  const candidates = turns.filter((turn) => {
    const timestamp = readClaudeNativeTurnMatchTimestamp(turn);
    return timestamp !== undefined && timestamp >= minTimestamp && turn.content.trim().length > 0;
  });
  const strictCandidates = candidates.filter((turn) => {
    const timestamp = readClaudeNativeTurnMatchTimestamp(turn);
    return timestamp !== undefined && timestamp >= lowerBoundMs;
  });
  if (strictCandidates.length > 0) {
    return strictCandidates[0] ?? null;
  }

  const truncatedTimestampCandidates = candidates.filter(
    (turn) => turn.timestamp === undefined || turn.timestamp >= lowerBoundMs,
  );

  // Bugfix: the Claude native log turnIndex and the Spark turnIndex can drift after session/load, legacy error-synthesis messages,
  // and cross-provider resume. When restoring the body, userTimestamp must be checked first to determine which
  // user turn an assistant belongs to, otherwise a nearby assistant appended by session/load (e.g. No response requested)
  // slips into this turn on its newer assistant timestamp and the old turn's API Error overwrites the current successful reply.
  // Bugfix: but a Claude native log user timestamp may be truncated to seconds. With prompts sent in quick succession,
  // the previous turn's user also falls into the 1s tolerance window; old turns whose assistant write time predates this turn's send
  // must then be excluded, and among the remaining candidates the last one in log order is the visible assistant closest to the current prompt.
  // Do not search forward for a terminal state, to avoid jumping into a later turn's body when the current turn has not written its terminal state yet.
  return truncatedTimestampCandidates.at(-1) ?? null;
}

export function parseClaudeNativeVisibleAssistantTurns(
  records: readonly JsonLineRecord[],
): ClaudeNativeVisibleAssistantTurn[] {
  const turns: ClaudeNativeVisibleAssistantTurn[] = [];
  let currentTurnIndex = -1;
  let currentUserTimestamp: number | undefined;
  let pendingAssistantContent = "";
  let pendingAssistantTerminal = false;
  let pendingAssistantTimestamp: number | undefined;

  const flushPendingAssistant = () => {
    if (!pendingAssistantContent || currentTurnIndex < 0) {
      pendingAssistantContent = "";
      pendingAssistantTerminal = false;
      pendingAssistantTimestamp = undefined;
      return;
    }

    // Key business logic: the prompt-end fallback must know not only that there is a body, but also whether this turn's
    // native Claude log has already written a terminal state like end_turn/max_tokens. Otherwise the opening text
    // of the tool_use stage is mistaken for the final reply.
    turns.push({
      turnIndex: currentTurnIndex,
      content: pendingAssistantContent,
      terminal: pendingAssistantTerminal,
      ...(currentUserTimestamp !== undefined ? { userTimestamp: currentUserTimestamp } : {}),
      ...(pendingAssistantTimestamp !== undefined ? { timestamp: pendingAssistantTimestamp } : {}),
    });
    pendingAssistantContent = "";
    pendingAssistantTerminal = false;
    pendingAssistantTimestamp = undefined;
  };

  for (const entry of records) {
    const userText = extractClaudeUserText(entry);
    if (userText) {
      flushPendingAssistant();
      currentTurnIndex += 1;
      currentUserTimestamp = readEntryTimestamp(entry);
      continue;
    }

    const assistantText = extractClaudeAssistantText(entry);
    if (!assistantText || currentTurnIndex < 0) {
      continue;
    }

    pendingAssistantContent += assistantText;
    pendingAssistantTerminal =
      pendingAssistantTerminal || isTerminalAssistantStopReason(readAssistantStopReason(entry));
    pendingAssistantTimestamp = readEntryTimestamp(entry) ?? pendingAssistantTimestamp;
  }

  flushPendingAssistant();
  return turns;
}

export async function readClaudeNativeVisibleAssistantTurnsFile(
  filePath: string,
): Promise<ClaudeNativeVisibleAssistantTurn[]> {
  const records = await readJsonLinesFile(filePath);
  return parseClaudeNativeVisibleAssistantTurns(records);
}

function extractClaudeSystemDiagnosticText(entry: JsonLineRecord): string | null {
  if (entry.type !== "system") {
    return null;
  }

  const level = readTrimmedString(entry.level);
  const subtype = readTrimmedString(entry.subtype);
  if (level !== "warning" && subtype !== "local_command") {
    return null;
  }

  const content = readTrimmedString(entry.content);
  if (content) {
    // Bugfix: Claude Code 2.1.148 writes unknown slash commands as
    // system/local_command/info and wraps the error inside local-command-stdout tags.
    // Here we only strip the tags and keep the diagnostic text, avoiding a fall through to the generic "Agent produced no reply".
    return sanitizeClaudeDiagnosticText(content);
  }

  const message = isObjectRecord(entry.message) ? entry.message : undefined;
  const messageContent = readTrimmedString(message?.content);
  return messageContent ? sanitizeClaudeDiagnosticText(messageContent) : null;
}

export function parseClaudeNativeUnknownCommandWarnings(
  records: readonly JsonLineRecord[],
): ClaudeNativeUnknownCommandWarning[] {
  const warnings: ClaudeNativeUnknownCommandWarning[] = [];

  for (const entry of records) {
    const text = extractClaudeSystemDiagnosticText(entry);
    if (!text) {
      continue;
    }

    const timestamp = readEntryTimestamp(entry);
    const unknownCommandMatch = text.match(CLAUDE_NATIVE_UNKNOWN_COMMAND_RE);
    if (unknownCommandMatch?.[1]) {
      warnings.push({
        command: unknownCommandMatch[1],
        ...(timestamp !== undefined ? { timestamp } : {}),
      });
      continue;
    }

    const argsMatch = text.match(CLAUDE_NATIVE_UNKNOWN_SKILL_ARGS_RE);
    const latest = warnings.at(-1);
    if (!argsMatch?.[1] || !latest || latest.args) {
      continue;
    }

    const latestTimestamp = latest.timestamp;
    const isSameWarningGroup =
      timestamp === undefined ||
      latestTimestamp === undefined ||
      Math.abs(timestamp - latestTimestamp) <= CLAUDE_NATIVE_UNKNOWN_COMMAND_ARGS_MAX_GAP_MS;
    if (isSameWarningGroup) {
      // Bugfix: Claude Code splits unknown slash commands into two system warnings:
      // one carries the command name, the other the arguments. Merging them here is what lets Spark show the user an actionable failure reason.
      latest.args = argsMatch[1].trim();
    }
  }

  return warnings;
}

export function selectClaudeNativeUnknownCommandWarningAfter(
  warnings: readonly ClaudeNativeUnknownCommandWarning[],
  lowerBoundMs: number,
): ClaudeNativeUnknownCommandWarning | null {
  const minTimestamp = lowerBoundMs - CLAUDE_NATIVE_PROMPT_MATCH_TOLERANCE_MS;
  const candidates = warnings.filter((warning) => {
    return warning.timestamp === undefined || warning.timestamp >= minTimestamp;
  });
  const strictCandidates = candidates.filter((warning) => {
    return warning.timestamp === undefined || warning.timestamp >= lowerBoundMs;
  });
  return strictCandidates[0] ?? candidates.at(-1) ?? null;
}

export async function readClaudeNativeUnknownCommandWarningsFile(
  filePath: string,
): Promise<ClaudeNativeUnknownCommandWarning[]> {
  const records = await readJsonLinesFile(filePath);
  return parseClaudeNativeUnknownCommandWarnings(records);
}

export async function parseClaudeNativeSessionFile(params: {
  filePath: string;
  workspacePath: string;
  sessionId: string;
  sourcePath?: string;
  fallbackCreatedAt?: number;
  fallbackUpdatedAt?: number;
}): Promise<ClaudeNativeImportedSessionSource> {
  const [records, sourceStat] = await Promise.all([
    readJsonLinesFile(params.filePath),
    stat(params.filePath),
  ]);

  return parseClaudeNativeSessionRecords({
    records,
    workspacePath: params.workspacePath,
    sessionId: params.sessionId,
    sourcePath: params.sourcePath ?? params.filePath,
    fallbackCreatedAt: params.fallbackCreatedAt ?? Math.trunc(sourceStat.birthtimeMs),
    fallbackUpdatedAt: params.fallbackUpdatedAt ?? Math.trunc(sourceStat.mtimeMs),
  });
}
