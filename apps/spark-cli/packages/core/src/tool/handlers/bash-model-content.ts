import {
  BashOutputSchema,
  parseImageDataUrl,
  type BashOutput,
  type ModelMessageContent,
} from "@spark/contracts";
import {
  formatCompactPersistedOutputContent,
  truncateMiddleForModel,
} from "../result-persistence-format.js";
import { isBashProviderErrorStatus } from "./bash-semantics.js";

const ASSISTANT_BLOCKING_BUDGET_MS = 15_000;
// A synchronous subagent's background commands: notifications are sealed when the subagent ends; none will follow the final reply.
const SYNC_SUBAGENT_NOTIFICATION =
  "If it exits while you are still working you will be notified, but it is terminated when you give your final response and no notification can follow that \u2014 so do not end your turn to wait for it; if you need its result, wait for it before giving your final response.";
// When a background command changes directory: the session cwd is not written back when the background command ends.
const BACKGROUND_CWD_UNCHANGED =
  "directory changes made by the backgrounded command do not apply to subsequent commands.";
const READ_TOOL_NAME = "Read";

export function formatBashModelContent(output: unknown): ModelMessageContent {
  const parsed = BashOutputSchema.safeParse(output);
  if (!parsed.success) return stringifyFallback(output);

  const result = parsed.data;
  if (hasStructuredContent(result)) {
    return result.structuredContent as ModelMessageContent;
  }

  // A Bash failure returns as a result object; the model-visible error result should stay plain text.
  if (isBashOutputProviderError(result)) {
    return formatProviderErrorContent(result);
  }

  const imageContent = maybeImageContent(result);
  if (imageContent) return imageContent;

  return formatTextContentForModel(result);
}

/** True when formatBashModelContent took the failure branch: the body keeps head and tail by characters, with a definite cap.*/
export function isBashModelContentBounded(output: unknown): boolean {
  const parsed = BashOutputSchema.safeParse(output);
  return (
    parsed.success && !hasStructuredContent(parsed.data) && isBashOutputProviderError(parsed.data)
  );
}

function hasStructuredContent(result: BashOutput): boolean {
  return Array.isArray(result.structuredContent) && result.structuredContent.length > 0;
}

export function formatPersistedBashModelContent(input: {
  content: string;
  output: unknown;
  persistedPath: string;
  originalBytes: number;
}): ModelMessageContent | undefined {
  if (!BashOutputSchema.safeParse(input.output).success) return undefined;
  // The serializer already wrote the complete Bash provider-visible content into the artifact;
  // here only that content may be previewed - re-entering the ordinary formatter would append the full stderr/provider-error text back into the model context.
  return formatCompactPersistedOutputContent({
    content: input.content,
    originalBytes: input.originalBytes,
    persistedPath: input.persistedPath,
  });
}

// A failed command's output is not persisted: the first 30000 bytes collected inline are used, head and tail kept when longer; beyond 30000 bytes is invisible.
// Fix reason: when anything over 30000 bytes was persisted with only a 2KB head given, the model could not see the error cause near the end of the stretch.
// A hard timeout also goes through here: the timeout line (stderr) is ordered before the output, with no interruption marker.
// The output keeps its leading blank lines (they may be part of the output), stripping only trailing whitespace; a success result still strips leading blank lines.
function formatProviderErrorContent(result: BashOutput): string {
  const stdout = result.stdout.trimEnd();
  const stderr = result.stderr.trim();
  const parts = result.status === "timed_out" ? [stderr, stdout] : [stdout, stderr];
  return truncateMiddleForModel(
    [`Exit code ${result.exitCode}`, ...parts].filter(Boolean).join("\n").trim(),
  );
}

function formatTextContentForModel(result: BashOutput): string {
  return [
    formatStdoutContentForModel(result),
    formatStderrForModel(result),
    formatBackgroundInfoForModel(result),
    result.staleReadFileStateHint?.trim() ?? "",
    result.ghRateLimitHint?.trim() ?? "",
  ]
    .filter(Boolean)
    .join("\n");
}

function formatStdoutContentForModel(result: BashOutput): string {
  let processedStdout = formatStdoutForModel(result.stdout);
  const persistedOutputPath =
    result.status === "backgrounded"
      ? undefined
      : (result.persistedOutputPath ?? result.rawOutputPath);
  if (persistedOutputPath) {
    processedStdout = formatCompactPersistedOutputContent({
      content: processedStdout,
      originalBytes: observedOutputBytes(result),
      persistedPath: persistedOutputPath,
    });
  }
  return processedStdout;
}

function stringifyFallback(output: unknown): string {
  if (typeof output === "string") return output;
  try {
    return JSON.stringify(output) ?? String(output);
  } catch {
    return String(output);
  }
}

function formatStdoutForModel(stdout: string): string {
  if (!stdout) return "";
  return stdout.replace(/^(\s*\n)+/, "").trimEnd();
}

function formatStderrForModel(result: BashOutput): string {
  let message = result.stderr.trim();
  if (result.interrupted) {
    if (message) message += "\n";
    message += "<error>Command was aborted before completion</error>";
  }
  return message;
}

export function isBashOutputProviderError(output: unknown): boolean {
  if (!isRecord(output)) return false;
  return isBashProviderErrorStatus(output);
}

function formatBackgroundInfoForModel(result: BashOutput): string {
  const info = formatBackgroundStartForModel(result);
  if (!info || !result.backgroundSessionCwd) return info;
  return `${info}\nSession cwd remains ${result.backgroundSessionCwd}; ${BACKGROUND_CWD_UNCHANGED}`;
}

function formatBackgroundStartForModel(result: BashOutput): string {
  if (!result.backgroundTaskId) return "";
  const outputText = formatBackgroundOutputPaths(result);
  if (result.assistantAutoBackgrounded) {
    return `Command exceeded the assistant-mode blocking budget (${ASSISTANT_BLOCKING_BUDGET_MS / 1000}s) and was moved to the background with ID: ${result.backgroundTaskId}. It is still running \u2014 you will be notified when it completes.${outputText} In assistant mode, delegate long-running work to a subagent or use run_in_background to keep this conversation responsive.`;
  }
  if (result.backgroundedByUser) {
    return `Command was manually backgrounded by user with ID: ${result.backgroundTaskId}.${stripTrailingPeriod(outputText)}`;
  }
  const readHint = outputText
    ? ` To check interim output, use ${READ_TOOL_NAME} on that file path.`
    : "";
  const notification = result.backgroundInSyncSubagent
    ? SYNC_SUBAGENT_NOTIFICATION
    : "You will be notified when it completes.";
  if (result.timedOutAfterMs !== undefined) {
    const timeoutSeconds = Math.max(1, Math.round(result.timedOutAfterMs / 1000));
    return `Command did not complete within its ${timeoutSeconds}s timeout and was moved to the background (ID: ${result.backgroundTaskId}).${outputText} ${notification}${readHint}`;
  }
  return `Command running in background with ID: ${result.backgroundTaskId}.${outputText} ${notification}${readHint}`;
}

function formatBackgroundOutputPaths(result: BashOutput): string {
  // Bash's stdout/stderr already went straight into the single output file; appending the stdout/stderr legacy paths again
  // would show the model dual-path information inconsistent with the single output file.
  const outputPath =
    result.rawOutputPath ??
    result.persistedOutputPath ??
    result.stdoutPersistedOutputPath ??
    result.stderrPersistedOutputPath;
  return outputPath ? ` Output is being written to: ${outputPath}.` : "";
}

function stripTrailingPeriod(value: string): string {
  return value.endsWith(".") ? value.slice(0, -1) : value;
}

function observedOutputBytes(result: BashOutput): number {
  if (typeof result.persistedOutputSize === "number") return result.persistedOutputSize;
  if (
    typeof result.stdoutPersistedOutputSize === "number" ||
    typeof result.stderrPersistedOutputSize === "number"
  ) {
    return (result.stdoutPersistedOutputSize ?? 0) + (result.stderrPersistedOutputSize ?? 0);
  }
  return (
    (result.stdoutBytes ?? Buffer.byteLength(result.stdout, "utf8")) +
    (result.stderrBytes ?? Buffer.byteLength(result.stderr, "utf8"))
  );
}

function maybeImageContent(result: BashOutput): ModelMessageContent | undefined {
  if (!result.isImage) return undefined;
  const parsed = parseImageDataUrl(result.stdout, { allowWhitespace: true });
  if (!parsed) return undefined;
  return [
    {
      type: "image",
      mediaType: parsed.mediaType,
      dataUrl: parsed.dataUrl,
    },
  ];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
