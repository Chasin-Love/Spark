import {
  CoreErrorType,
  createCoreError,
  isCoreError,
  readUnparsedToolInput,
} from "@spark/contracts";
import {
  createInitialInputValidationModelContent,
  createUnparsedToolInputModelContent,
  formatToolInputValidationError,
  selectRuntimeFailureIssues,
} from "../input-validation-model-content.js";
import { validateJsonSchemaValue } from "../json-schema.js";
import type { ToolInputValidationIssue } from "../tool-input-validation-issues.js";
import type { ToolEntry } from "../types.js";

const INITIAL_INPUT_VALIDATION_MODEL_CONTENT_KEY = "initialInputValidationModelContent";
const HOOK_REWRITE_INVALID_NOTE =
  "The tool input from the model was valid; the hook's rewrite of it was not.";

export function validateOutput(output: unknown, entry: ToolEntry): void {
  const runtimeSchemaValidation = validateRuntimeSchema(output, entry.runtimeOutputSchema);
  if (runtimeSchemaValidation === true) return;
  if (Array.isArray(runtimeSchemaValidation)) {
    throw createCoreError(
      CoreErrorType.ToolExecutionFailed,
      "Tool output failed runtimeOutputSchema validation",
      {
        context: {
          errors: runtimeSchemaValidation.slice(0, 20),
          toolName: entry.metadata.name,
        },
        recoverable: false,
      },
    );
  }

  const validation = validateJsonSchemaValue(output, entry.outputSchema);
  if (validation.valid) return;

  throw createCoreError(
    CoreErrorType.ToolExecutionFailed,
    "Tool output failed outputSchema validation",
    {
      context: {
        errors: validation.errors.slice(0, 20),
        toolName: entry.metadata.name,
      },
      recoverable: false,
    },
  );
}

function validateRuntimeSchema(output: unknown, schema: unknown): true | string[] | undefined {
  if (!isSafeParseSchema(schema)) return undefined;
  const parsed = schema.safeParse(output);
  if (parsed.success) return true;
  return parsed.error.issues.map((issue) => issue.message);
}

function isSafeParseSchema(schema: unknown): schema is {
  safeParse: (
    value: unknown,
  ) =>
    | { success: true; data: unknown }
    | { success: false; error: { issues: Array<{ message: string }> } };
} {
  return (
    typeof schema === "object" &&
    schema !== null &&
    "safeParse" in schema &&
    typeof (schema as { safeParse?: unknown }).safeParse === "function"
  );
}

export function validateInput(input: unknown, entry: ToolEntry): Error | undefined {
  const validation = validateJsonSchemaValue(input, entry.inputSchema);
  if (validation.valid) return undefined;

  return createInputValidationError(entry, validation.errors);
}

/**
 * When the model-emitted input is not legal JSON (a marker the adapter left, docs/model-tool-call-validation.md "Malformed tool input JSON")
 * return the error: before schema validation, validateInput, hook and permissions, the tool does not execute. The model's original input object must be inspected:
 * after runtime schema parsing a new object is obtained, and the marker is gone.
 */
export function createUnparsedToolInputError(
  toolName: string,
  modelInput: unknown,
): Error | undefined {
  const unparsed = readUnparsedToolInput(modelInput);
  if (!unparsed) return undefined;
  return createCoreError(
    CoreErrorType.ToolExecutionFailed,
    "Tool input could not be parsed as JSON",
    {
      context: {
        inputLength: unparsed.length,
        toolName,
        [INITIAL_INPUT_VALIDATION_MODEL_CONTENT_KEY]: createUnparsedToolInputModelContent(
          toolName,
          unparsed,
        ),
      },
      recoverable: true,
    },
  );
}

/**
 * The PreToolUse-hook-rewritten input fails the schema. The result carries no <tool_use_error>, same as a hook refusal.
 * Fix reason: previously there was only `Tool input failed inputSchema validation`; the model believed its own input was wrong and would change it and retry.
 * After merging multiple hooks' results, which one rewrote is unknowable, so no hook source is written.
 */
export function validateHookUpdatedInput(input: unknown, entry: ToolEntry): Error | undefined {
  const validation = validateJsonSchemaValue(input, entry.inputSchema);
  if (validation.valid) return undefined;
  const toolName = entry.metadata.name;
  return createCoreError(
    CoreErrorType.ToolExecutionFailed,
    `PreToolUse hook for ${toolName} returned updatedInput that failed schema validation: ${formatToolInputValidationError(
      toolName,
      validation.issues,
    )}\n${HOOK_REWRITE_INVALID_NOTE}`,
    {
      context: { errors: validation.errors.slice(0, 20), toolName },
      recoverable: true,
    },
  );
}

export function validateInitialModelToolInput(
  input: unknown,
  entry: ToolEntry,
  runtimeValidationIssues?: readonly ToolInputValidationIssue[],
  describeFailure?: () => string,
): Error | undefined {
  const validation = validateJsonSchemaValue(input, entry.inputSchema);
  // Fix reason: JSON Schema cannot check URL / regex formats, exclusiveMinimum, trimmed length and refine. Previously only
  // JSON Schema was consulted here; these inputs passed validateInput, hook and permissions (some even popping the confirmation window), and the raw
  // ZodError JSON was thrown only at the handler. When the runtime parser reports readable issues, return here; rules in docs/model-tool-call-validation.md.
  if (runtimeValidationIssues && runtimeValidationIssues.length > 0) {
    const issues = selectRuntimeFailureIssues(
      entry.inputSchema,
      runtimeValidationIssues,
      validation.valid ? [] : validation.issues,
    );
    return createInitialInputValidationError(
      entry,
      issues,
      issues.map((issue) => issue.message),
      describeFailure,
    );
  }
  if (validation.valid) return undefined;
  return createInitialInputValidationError(
    entry,
    validation.issues,
    validation.errors,
    describeFailure,
  );
}

// The first schema failure of the model's original arguments must hand the concrete problem back to the model; Hook- or permission-
// modified input belongs to a different lifecycle and cannot reuse this provider-visible content.
// describeFailure is caller-supplied correction guidance, generated only on failure, placed inside the wrapper.
function createInitialInputValidationError(
  entry: ToolEntry,
  issues: readonly ToolInputValidationIssue[],
  errors: string[],
  describeFailure: (() => string) | undefined,
): Error {
  const modelContent = createInitialInputValidationModelContent(entry, issues, describeFailure?.());
  return createInputValidationError(entry, errors, modelContent);
}

export function getInitialInputValidationModelContent(error: Error): string | undefined {
  if (!isCoreError(error) || error.type !== CoreErrorType.ToolExecutionFailed) {
    return undefined;
  }
  const modelContent = error.context?.[INITIAL_INPUT_VALIDATION_MODEL_CONTENT_KEY];
  return typeof modelContent === "string" ? modelContent : undefined;
}

function createInputValidationError(
  entry: ToolEntry,
  errors: string[],
  modelContent?: string,
): Error {
  return createCoreError(
    CoreErrorType.ToolExecutionFailed,
    "Tool input failed inputSchema validation",
    {
      context: {
        errors: errors.slice(0, 20),
        toolName: entry.metadata.name,
        ...(modelContent === undefined
          ? {}
          : { [INITIAL_INPUT_VALIDATION_MODEL_CONTENT_KEY]: modelContent }),
      },
      recoverable: true,
    },
  );
}
