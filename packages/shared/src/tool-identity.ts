export const SPARK_KNOWN_TOOL_NAMES = [
  "Read",
  "Write",
  "Edit",
  "ApplyPatch",
  "Bash",
  "Glob",
  "Grep",
  "WebFetch",
  "WebSearch",
  "web_search",
  "TodoRead",
  "TodoWrite",
  "GoalRead",
  "ReadSessionContext",
  "AskUserQuestion",
  "SendMessage",
  "RespondToCoordinator",
  "TaskOutput",
  "TaskStop",
  "js",
  "js_reset",
  "js_add_node_module_dir",
  "mcp__node_repl__js",
  "mcp__node_repl__js_reset",
  "mcp__node_repl__js_add_node_module_dir",
  "Agent",
  "Task",
  "Skill",
  "CreateWorkflow",
  // The amend entry: register it into the workflow family so the confirmation window
  // selects the run confirmation block by family; the tool row side splits by name first (resolveRenderer.ts), so the family fallback does not swallow it.
  "AmendWorkflow",
  // Blank completion (docs/dynamic-workflow/launch.md "The `FillWorkflowHole` tool"): like AmendWorkflow, registered into the
  // workflow family; the confirmation window selects the run confirmation block by family, and the tool row side splits by name first to the CreateWorkflow renderer to swap in the blank vocabulary.
  "FillWorkflowHole",
  // The wire name is the snake_case submit_result (the only one in the repo), and the underscore must be literally present:
  // when unregistered, the UI identity falls back to unknown, and the submission of a dynamic workflow actor lands in the raw fallback renderer.
  "submit_result",
] as const;

export type SparkKnownToolName = (typeof SPARK_KNOWN_TOOL_NAMES)[number];

export type SparkToolFamily =
  | "file-read"
  | "file-write"
  | "shell"
  | "search"
  | "web-fetch"
  | "todo"
  | "ask-user-question"
  | "agent"
  | "skill"
  | "goal"
  | "session-context"
  | "message"
  | "task-control"
  | "node-repl"
  | "workflow";

const TOOL_FAMILY_BY_NAME: Record<SparkKnownToolName, SparkToolFamily> = {
  Read: "file-read",
  Write: "file-write",
  Edit: "file-write",
  ApplyPatch: "file-write",
  Bash: "shell",
  Glob: "search",
  Grep: "search",
  WebFetch: "web-fetch",
  WebSearch: "search",
  web_search: "search",
  TodoRead: "todo",
  TodoWrite: "todo",
  GoalRead: "goal",
  ReadSessionContext: "session-context",
  AskUserQuestion: "ask-user-question",
  SendMessage: "message",
  RespondToCoordinator: "message",
  TaskOutput: "task-control",
  // When TaskStop is unregistered, the UI identity falls back to unknown and finally lands in the raw fallback renderer.
  TaskStop: "task-control",
  js: "node-repl",
  js_reset: "node-repl",
  js_add_node_module_dir: "node-repl",
  // node_repl is exposed by MCP, so the tool name that enters the UI carries the MCP prefix.
  // If only the old built-in name were registered here, the dedicated REPL renderer would fall back to the unknown fallback.
  mcp__node_repl__js: "node-repl",
  mcp__node_repl__js_reset: "node-repl",
  mcp__node_repl__js_add_node_module_dir: "node-repl",
  Agent: "agent",
  Task: "agent",
  Skill: "skill",
  CreateWorkflow: "workflow",
  AmendWorkflow: "workflow",
  FillWorkflowHole: "workflow",
  submit_result: "workflow",
};

const TOOL_NAME_BY_LOWER = new Map<string, SparkKnownToolName>(
  SPARK_KNOWN_TOOL_NAMES.map((toolName) => [toolName.toLowerCase(), toolName]),
);

export function normalizeSparkToolName(
  value: string | null | undefined,
): SparkKnownToolName | null {
  const normalized = value?.trim();
  if (!normalized) {
    return null;
  }

  return TOOL_NAME_BY_LOWER.get(normalized.toLowerCase()) ?? null;
}

export function getSparkToolFamilyForName(
  value: string | null | undefined,
): SparkToolFamily | null {
  const toolName = normalizeSparkToolName(value);
  return toolName ? TOOL_FAMILY_BY_NAME[toolName] : null;
}

export function isSparkToolFamily(
  value: string | null | undefined,
  family: SparkToolFamily,
): boolean {
  return getSparkToolFamilyForName(value) === family;
}

export function isSparkFileContentWriteToolName(value: string | null | undefined): boolean {
  return normalizeSparkToolName(value) === "Write";
}
