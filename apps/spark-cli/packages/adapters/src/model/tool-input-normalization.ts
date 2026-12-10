import { markUnparsedToolInput, type Logger } from "@spark/contracts";

interface NormalizeModelToolInputOptions {
  logger?: Logger;
  source: "generateText" | "streamText";
  toolName?: string;
}

export function normalizeModelToolInput(
  input: unknown,
  options: NormalizeModelToolInputOptions,
): unknown {
  if (input === undefined) {
    return {};
  }
  if (input === null) {
    // The upstream first parses a legal JSON literal "null" into a native null;
    // here it must use the same recovery semantics as string parse-null, and must not fake the original length.
    warnAndRecoverMalformedToolInput(new TypeError("Model tool input must not be null"), options, {
      inputType: "null",
    });
    return {};
  }
  if (typeof input !== "string") {
    return input;
  }
  // Whitespace-only counts as "no arguments given" same as an empty string, not a parse failure (otherwise one sibling input reports missing args, the other reports unparseable JSON).
  if (input.trim().length === 0) {
    return {};
  }

  let normalizedInput: unknown;
  try {
    normalizedInput = JSON.parse(stripByteOrderMark(input));
  } catch (error) {
    warnAndRecoverMalformedToolInput(
      error,
      options,
      { inputLength: input.length },
      "unparsed_marker",
    );
    // The AI SDK already provided a final tool-call; throwing invalid_model_response here
    // would wrongly escalate an argument error into a whole model request failure.
    // Fix reason: it used to degrade to a plain {}, so tools with required args reported "missing arguments" and tools without executed directly with empty input.
    // Now it returns a marked {}, from which the executor returns an unparseable-JSON error and does not execute the tool; the marker does not enter JSON,
    // so provider history and persistence stay {} (docs/model-tool-call-validation.md, "Malformed tool input JSON").
    return markUnparsedToolInput(input);
  }
  if (normalizedInput === null) {
    // JSON null is syntactically legal but cannot represent tool arguments. It degrades to an empty object, letting the existing tool schema decide the outcome.
    warnAndRecoverMalformedToolInput(new TypeError("Model tool input must not be null"), options, {
      inputLength: input.length,
    });
    return {};
  }
  return normalizedInput;
}

/**
 * \`recovery\` distinguishes two recoveries: \`unparsed_marker\` is a JSON parse failure returning a marked \`{}\` (the executor reports a parse error);
 * \`empty_object\` is \`null\`, returning a plain \`{}\` (through schema). Use it to tell them apart in logs.
 */
function warnAndRecoverMalformedToolInput(
  error: unknown,
  options: NormalizeModelToolInputOptions,
  inputContext: { inputLength: number } | { inputType: "null" },
  recovery: "empty_object" | "unparsed_marker" = "empty_object",
): void {
  options.logger?.warn("Model tool input JSON normalization failed", {
    event: "model.tool_input.normalize_failed",
    ...inputContext,
    module: "adapters.model.tool-input-normalization",
    parseErrorType: parseErrorType(error),
    recovery,
    source: options.source,
    status: "failed",
    toolName: options.toolName,
  });
}

function stripByteOrderMark(input: string): string {
  return input.startsWith("\uFEFF") ? input.slice(1) : input;
}

function parseErrorType(error: unknown): string {
  return error instanceof Error && error.name ? error.name : typeof error;
}
