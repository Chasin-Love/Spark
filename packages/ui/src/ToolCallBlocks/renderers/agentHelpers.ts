import type { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { ToolCallBlockRenderContext } from "@/ToolCallBlocks/shared.js";
import { isSubagentColor } from "@/lib/subagentColors.js";
import { BACKGROUND_AGENT_LAUNCH_RECEIPT_PREFIX } from "@/lib/sparkSessionProjection.js";

type AgentIntl = ReturnType<typeof useSparkIntl>["intl"];
type AgentToolCall = ToolCallBlockRenderContext["toolCallNode"]["toolCall"];
const DEFAULT_AGENT_TYPE_LABEL = "general-purpose";

export function formatAgentMessage(intl: AgentIntl, id: string, fallback: string) {
  const message = intl.formatMessage({ id });
  // If an agent tool block's language pack misses a key, SSR/static rendering prints the internal i18n key verbatim into the UI;
  // not only do test assertions fail, the real interface exposes implementation details. Here we uniformly fall back to stable terminology.
  return message === id ? fallback : message;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(
  value: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate !== "string") {
      continue;
    }

    const trimmed = candidate.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }

  return undefined;
}

function readTextFromUnknown(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim().length > 0) {
    return value;
  }

  if (Array.isArray(value)) {
    const text = value
      .map((item) => readTextFromUnknown(item))
      .filter((item): item is string => typeof item === "string" && item.length > 0)
      .join("\n");
    return text || undefined;
  }

  if (!isPlainRecord(value)) {
    return undefined;
  }

  const text = readStringField(value, ["text"]);
  if (text) {
    return text;
  }

  return readTextFromUnknown(value.content);
}

function readStringFromNestedRecord(value: unknown, path: readonly string[]): string | undefined {
  let current: unknown = value;
  for (const key of path) {
    if (!isPlainRecord(current)) {
      return undefined;
    }
    current = current[key];
  }

  return typeof current === "string" && current.trim().length > 0 ? current.trim() : undefined;
}

function parseJsonObject(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readRecordFromUnknown(value: unknown): Record<string, unknown> | null {
  if (isPlainRecord(value)) {
    return value;
  }

  const text = readTextFromUnknown(value);
  return text ? parseJsonObject(text) : null;
}

function readCodexSubagentNickname(toolCall: AgentToolCall): string | undefined {
  const rawNickname =
    readStringFromNestedRecord(toolCall.raw, ["_meta", "forge", "nickname"]) ??
    readStringFromNestedRecord(toolCall.raw, ["nickname"]);
  if (rawNickname) {
    return rawNickname;
  }

  if (isPlainRecord(toolCall.input)) {
    const inputNickname = readStringField(toolCall.input, ["nickname"]);
    if (inputNickname) {
      return inputNickname;
    }
  }

  const outputText = readTextFromUnknown(toolCall.output);
  if (!outputText) {
    return undefined;
  }

  const parsedOutput = parseJsonObject(outputText);
  if (!parsedOutput) {
    return undefined;
  }

  return readStringField(parsedOutput, ["nickname"]);
}

function isImplementationToolTitle(title: string): boolean {
  const normalized = title
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return normalized === "agent" || normalized === "task" || normalized === "spawn_agent";
}

function readAgentNameFromRecord(value: Record<string, unknown> | null): string | undefined {
  return value
    ? readStringField(value, [
        "agentType",
        "agent_type",
        "subagentType",
        "subagent_type",
        "name",
        "nickname",
      ])
    : undefined;
}

function readAgentPrimaryDescription(value: Record<string, unknown> | null): string | undefined {
  return value ? readStringField(value, ["description", "summary", "message"]) : undefined;
}

export function getAgentKindLabel(
  toolCall: AgentToolCall,
  fallbackLabel: string,
  authoritativeAgentType?: string,
) {
  const outputRecord = readRecordFromUnknown(toolCall.output);
  const inputRecord = isPlainRecord(toolCall.input) ? toolCall.input : null;
  const rawRecord = isPlainRecord(toolCall.raw) ? toolCall.raw : null;
  const rawName =
    readStringFromNestedRecord(toolCall.raw, ["_meta", "forge", "agentType"]) ??
    readStringFromNestedRecord(toolCall.raw, ["_meta", "forge", "agent_type"]) ??
    readStringFromNestedRecord(toolCall.raw, ["_meta", "forge", "subagent_type"]);

  // Streaming input's half-written JSON temporarily has no readable subagent_type; falling back to "the model omitted the field"
  // general-purpose at the first unreadable read would misreport the first frame and then jump to the real type. Only when inputPreviewComplete is explicitly true
  // can we confirm the field was truly omitted; the projected subagentRow type is shown first as the runtime-authoritative result.
  const explicitName =
    (authoritativeAgentType?.trim() || undefined) ??
    readAgentNameFromRecord(outputRecord) ??
    readCodexSubagentNickname(toolCall) ??
    readAgentNameFromRecord(inputRecord) ??
    rawName;
  if (explicitName) {
    return explicitName;
  }

  return rawRecord?.inputPreviewComplete === true ? fallbackLabel || DEFAULT_AGENT_TYPE_LABEL : "";
}

export function getAgentColor(toolCall: AgentToolCall) {
  const outputRecord = readRecordFromUnknown(toolCall.output);
  const inputRecord = isPlainRecord(toolCall.input) ? toolCall.input : null;
  const rawColor =
    readStringFromNestedRecord(toolCall.raw, ["_meta", "forge", "color"]) ??
    readStringFromNestedRecord(toolCall.raw, ["color"]) ??
    readAgentColorFromRecord(inputRecord) ??
    readAgentColorFromRecord(outputRecord);

  return rawColor && isSubagentColor(rawColor) ? rawColor : undefined;
}

function readAgentColorFromRecord(value: Record<string, unknown> | null): string | undefined {
  return value ? readStringField(value, ["color", "agentColor", "agent_color"]) : undefined;
}

export function readBackgroundAgentInfo(toolCall: AgentToolCall) {
  const raw = isPlainRecord(toolCall.raw) ? toolCall.raw : null;
  const meta = raw && isPlainRecord(raw._meta) ? raw._meta : null;
  const forge = meta && isPlainRecord(meta.forge) ? meta.forge : null;
  const forgeBackgroundAgent =
    forge && isPlainRecord(forge.backgroundAgent) ? forge.backgroundAgent : null;
  const taskNotification =
    forge && isPlainRecord(forge.taskNotification) ? forge.taskNotification : null;
  const backgroundAgent = forgeBackgroundAgent;
  const input = isPlainRecord(toolCall.input) ? toolCall.input : null;
  const outputRecord = readRecordFromUnknown(toolCall.output);
  const outputText = readTextFromUnknown(toolCall.output);
  const outputFile =
    (taskNotification && readStringField(taskNotification, ["outputFile", "output_file"])) ??
    (backgroundAgent && readStringField(backgroundAgent, ["outputFile", "output_file"])) ??
    (outputRecord && readStringField(outputRecord, ["outputFile", "output_file"])) ??
    outputText?.match(/output_file:\s*([^\s]+)/i)?.[1];
  // Reason for the fix: previously only the input's run_in_background and the receipt's output_file line were recognized. Agent always runs in the background, so the input
  // has no such field, and when the parent agent has no Read / Bash the receipt carries no output_file line either, so background Agent cards showed no background section;
  // now the structured output's async_launched and the launch receipt itself are recognized too. The input field survives only in old sessions.
  const launchedInBackground =
    outputRecord?.status === "async_launched" ||
    outputText?.startsWith(BACKGROUND_AGENT_LAUNCH_RECEIPT_PREFIX) === true;

  if (
    !launchedInBackground &&
    input?.run_in_background !== true &&
    input?.runInBackground !== true &&
    !outputFile
  ) {
    return null;
  }

  return { outputFile };
}

export function getAgentActivityContent(toolCall: AgentToolCall) {
  const taskNotificationResult =
    readStringFromNestedRecord(toolCall.raw, ["_meta", "forge", "taskNotification", "result"]) ??
    readStringFromNestedRecord(toolCall.raw, ["_meta", "forge", "taskNotification", "summary"]);
  if (taskNotificationResult) {
    // A background Agent's output_file is the complete sidechain transcript;
    // the task-notification result is the completion summary fit for the user to read. Show the summary first, avoiding a JSONL flood after expanding.
    return taskNotificationResult;
  }

  return toolCall.content?.trim();
}

export function getAgentPrimaryText(toolCall: AgentToolCall, fallbackLabel: string) {
  const nickname = readCodexSubagentNickname(toolCall);
  if (nickname) {
    return nickname;
  }

  if (typeof toolCall.title === "string" && toolCall.title.trim().length > 0) {
    const title = toolCall.title.trim();
    if (!isImplementationToolTitle(title)) {
      return title;
    }
  }

  if (isPlainRecord(toolCall.input)) {
    const description = readStringField(toolCall.input, ["description"]);
    if (description) {
      return description;
    }

    const subagentType = readStringField(toolCall.input, ["subagent_type"]);
    if (subagentType) {
      return subagentType;
    }

    const agentType = readStringField(toolCall.input, ["agent_type"]);
    if (agentType) {
      return agentType;
    }
  }

  const outputRecord = readRecordFromUnknown(toolCall.output);
  const outputDescription = readAgentPrimaryDescription(outputRecord);
  if (outputDescription) {
    return outputDescription;
  }

  const outputAgentName = readAgentNameFromRecord(outputRecord);
  if (outputAgentName) {
    return outputAgentName;
  }

  return fallbackLabel;
}

export function getAgentPrompt(toolCall: AgentToolCall) {
  if (isPlainRecord(toolCall.input)) {
    const prompt = readStringField(toolCall.input, ["prompt", "message", "description"]);
    if (prompt) {
      return prompt;
    }
  }

  if (typeof toolCall.input === "string" && toolCall.input.trim().length > 0) {
    return toolCall.input.trim();
  }

  return undefined;
}
