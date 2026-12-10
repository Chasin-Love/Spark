import type { UnparsedToolInput } from "@spark/contracts";
import type {
  ToolInputValidationIssue,
  ToolInputValidationPath,
} from "./tool-input-validation-issues.js";
import type { ToolEntry } from "./types.js";

/** The maximum number of lines listed for other-kind issues; the excess becomes a single count line.*/
const MAX_OTHER_ISSUE_LINES = 20;
/** The maximum code units kept of an other-kind issue's message.*/
const MAX_OTHER_ISSUE_MESSAGE_LENGTH = 500;

/** The text given to the model when tool input is not valid JSON (docs/model-tool-call-validation.md 'Malformed tool input JSON').*/
export function createUnparsedToolInputModelContent(
  toolName: string,
  unparsed: UnparsedToolInput,
): string {
  return [
    `<tool_use_error>InputValidationError: ${toolName} was called with input that could not be parsed as JSON.`,
    `You sent (first ${unparsed.preview.length} of ${unparsed.length} bytes): ${unparsed.preview}`,
    "Common causes: unescaped backslashes in file paths (use / or \\\\), unescaped control characters, or truncated output. Retry with valid JSON.</tool_use_error>",
  ].join("\n");
}

export function createInitialInputValidationModelContent(
  entry: ToolEntry,
  issues: readonly ToolInputValidationIssue[],
  note = "",
): string {
  return `<tool_use_error>InputValidationError: ${formatToolInputValidationError(
    entry.metadata.name,
    issues,
  )}${note}</tool_use_error>`;
}

/**
 * The issues given to the model on runtime parse failure; rules in docs/model-tool-call-validation.md. Runtime issues (zod 4's target
 * structure and order) are kept as-is; where the provider schema is stricter than the runtime schema, JSON Schema issues fill in:
 * - when the runtime reports a union failure at a position where JSON Schema reports none, swap in JSON Schema's issues below that position;
 * - Extra arguments, and missing arguments the provider requires that have no defaults and the runtime did not report, are appended after.
 */
export function selectRuntimeFailureIssues(
  inputSchema: ToolEntry["inputSchema"],
  runtimeIssues: readonly ToolInputValidationIssue[],
  jsonIssues: readonly ToolInputValidationIssue[],
): ToolInputValidationIssue[] {
  const issues = runtimeIssues.flatMap((issue) => {
    if (issue.code !== "invalid_union") return [issue];
    if (
      jsonIssues.some((json) => json.code === "invalid_union" && samePath(json.path, issue.path))
    ) {
      return [issue];
    }
    const providerIssues = jsonIssues.filter((json) => isWithinPath(json.path, issue.path));
    return providerIssues.length > 0 ? providerIssues : [issue];
  });
  for (const json of jsonIssues) {
    if (!isProviderOnlyStructuralIssue(json, inputSchema)) continue;
    if (issues.some((issue) => issue.code === json.code && samePath(issue.path, json.path)))
      continue;
    issues.push(json);
  }
  return issues;
}

function isProviderOnlyStructuralIssue(
  issue: ToolInputValidationIssue,
  inputSchema: ToolEntry["inputSchema"],
): boolean {
  if (issue.code === "unrecognized_keys") return true;
  if (issue.code !== "invalid_type" || !issue.message.includes("received undefined")) return false;
  const schemaNode = readSchemaAtPath(inputSchema, issue.path);
  return !schemaNode || !Object.hasOwn(schemaNode, "default");
}

function readSchemaAtPath(
  schema: ToolEntry["inputSchema"],
  path: ToolInputValidationPath,
): Record<string, unknown> | undefined {
  let current: unknown = schema;
  for (const segment of path) {
    if (!isRecord(current)) return undefined;
    if (typeof segment === "number") {
      current = current.items;
      continue;
    }
    current = isRecord(current.properties) ? current.properties[segment] : undefined;
  }
  return isRecord(current) ? current : undefined;
}

function samePath(left: ToolInputValidationPath, right: ToolInputValidationPath): boolean {
  return left.length === right.length && isWithinPath(left, right);
}

function isWithinPath(path: ToolInputValidationPath, parent: ToolInputValidationPath): boolean {
  return path.length >= parent.length && parent.every((segment, index) => path[index] === segment);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function formatToolInputValidationError(
  toolName: string,
  issues: readonly ToolInputValidationIssue[],
): string {
  const missingParameters = issues
    .filter(
      (issue) => issue.code === "invalid_type" && issue.message.includes("received undefined"),
    )
    .map((issue) => formatValidationPath(issue.path));
  // Fix reason: an extra argument inside a nested object used to print only the key, hiding which level it was at; now the issue's own path is joined in.
  const unexpectedParameters = issues.flatMap((issue) =>
    issue.code === "unrecognized_keys"
      ? issue.keys.map((key) => formatValidationPath([...issue.path, key]))
      : [],
  );
  const wrongTypes = issues.flatMap((issue) => {
    if (issue.code !== "invalid_type" || issue.message.includes("received undefined")) {
      return [];
    }
    return [
      {
        expected: issue.expected,
        param: formatValidationPath(issue.path),
        received: issue.message.match(/received (\w+)/)?.[1] ?? "unknown",
      },
    ];
  });

  const lines: string[] = [
    ...missingParameters.map((parameter) => `The required parameter \`${parameter}\` is missing`),
    ...unexpectedParameters.map(
      (parameter) => `An unexpected parameter \`${parameter}\` was provided`,
    ),
    ...wrongTypes.map(
      ({ expected, param, received }) =>
        `The parameter \`${param}\` type is expected as \`${expected}\` but provided as \`${received}\``,
    ),
  ];
  if (lines.length > 0) {
    // Fix reason: when there were argument-kind issues, the batch's other issues (range, format, enum) used to drop whole lines, so the model erred once more after fixing the missing arguments.
    const otherLines = issues.filter((issue) => !isParameterIssue(issue)).map(formatOtherIssue);
    lines.push(...otherLines.slice(0, MAX_OTHER_ISSUE_LINES));
    const unlisted = otherLines.length - MAX_OTHER_ISSUE_LINES;
    if (unlisted > 0) {
      lines.push(`(${unlisted} more ${unlisted === 1 ? "issue" : "issues"} not listed)`);
    }
    return `${toolName} failed due to the following ${
      lines.length > 1 ? "issues" : "issue"
    }:\n${lines.join("\n")}`;
  }

  return (
    JSON.stringify(
      issues,
      (_key, value) => (typeof value === "bigint" ? value.toString() : value),
      2,
    ) ?? "[]"
  );
}

function isParameterIssue(issue: ToolInputValidationIssue): boolean {
  return issue.code === "invalid_type" || issue.code === "unrecognized_keys";
}

function formatOtherIssue(issue: ToolInputValidationIssue): string {
  const path = formatValidationPath(issue.path);
  const subject = path === "" ? "The input" : `The parameter \`${path}\``;
  const message = truncateIssueMessage(issue.message.replace(/^Invalid input(?:: |$)/u, ""));
  if (message !== "") return `${subject} is invalid: ${message}`;
  return issue.code === "invalid_union"
    ? `${subject} matches none of the accepted forms`
    : `${subject} is invalid`;
}

function truncateIssueMessage(message: string): string {
  if (message.length <= MAX_OTHER_ISSUE_MESSAGE_LENGTH) return message;
  let head = message.slice(0, MAX_OTHER_ISSUE_MESSAGE_LENGTH);
  const last = head.charCodeAt(head.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) head = head.slice(0, -1);
  return `${head}\u2026 [+${message.length - head.length} chars]`;
}

function formatValidationPath(path: ToolInputValidationPath): string {
  if (path.length === 0) return "";
  return path.reduce<string>((formatted, segment, index) => {
    if (typeof segment === "number") return `${formatted}[${segment.toString()}]`;
    return index === 0 ? segment : `${formatted}.${segment}`;
  }, "");
}
