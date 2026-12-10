import type { SparkModelTrajectoryMessage } from "@spark/services";

export function trajectoryToolOutputs(message: SparkModelTrajectoryMessage): string[] {
  return message.parts.flatMap((part) =>
    part.kind === "tool-result" ? [formatTrajectoryToolPayload(part.output)] : [],
  );
}

export function trajectoryToolCallInputs(message: SparkModelTrajectoryMessage): string[] {
  return message.parts.flatMap((part) =>
    part.kind === "tool-call" ? [formatTrajectoryToolPayload(part.input)] : [],
  );
}

export function trajectoryToolHasError(message: SparkModelTrajectoryMessage): boolean {
  return message.parts.some(
    (part) =>
      (part.kind === "tool-result" && isErrorTextObject(part.output)) ||
      (part.kind === "tool-call" && isErrorTextObject(part.input)),
  );
}

export function trajectoryToolMetadata(message: SparkModelTrajectoryMessage): {
  names: string;
  ids: string;
} {
  const parts = message.parts.filter(
    (part) => part.kind === "tool-result" || part.kind === "tool-call",
  );
  return {
    names: parts.flatMap((part) => (part.toolName ? [part.toolName] : [])).join(", "),
    ids: parts
      .flatMap((part) => (part.toolCallId ? [displayTrajectoryToolCallId(part.toolCallId)] : []))
      .join(", "),
  };
}

function displayTrajectoryToolCallId(toolCallId: string): string {
  return toolCallId.startsWith("call_") ? toolCallId.slice("call_".length) : toolCallId;
}

function formatTrajectoryToolPayload(value: unknown): string {
  if (typeof value === "string") return value;
  // Tool Result errors use structured wrapping; display and copy should both use the real error text, avoiding transport-layer JSON leaking.
  const errorText = trajectoryToolPayloadErrorText(value);
  if (errorText !== undefined) return errorText;
  if (isStringContentObject(value)) return value.content;
  if (value === undefined) return "—";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function trajectoryToolPayloadErrorText(value: unknown): string | undefined {
  return isErrorTextObject(value) ? value.value : undefined;
}

function isErrorTextObject(value: unknown): value is { type: "error-text"; value: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "error-text" &&
    "value" in value &&
    typeof value.value === "string"
  );
}

function isStringContentObject(value: unknown): value is { content: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "content" in value &&
    typeof value.content === "string"
  );
}
