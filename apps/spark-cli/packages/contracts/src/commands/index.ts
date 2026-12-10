// ============================================================
// Custom Command Contracts - user-defined slash prompt commands
// ============================================================

import type { HookPluginContext } from "../hooks/index.js";
import type { ExecutionContext, TraceContext } from "../tracing/tracer.js";

export type CustomCommandScope = "project" | "user" | "system" | "admin";

export type CustomCommandSource = "agents" | "zcode" | "plugin";

export type CustomCommandDiagnosticSeverity = "warning" | "error";

export type CustomCommandDiagnosticCode =
  | "custom_command_duplicate_name"
  | "custom_command_invalid_frontmatter"
  | "custom_command_invalid_name"
  | "custom_command_read_failed"
  | "custom_command_root_not_found"
  | "custom_command_scan_failed"
  | "custom_command_too_large"
  | "custom_command_unknown_frontmatter";

export interface CustomCommandRoot {
  /** The directory-scoped name of an attached directory capability; not a project identity. */
  namespace?: string;
  path: string;
  plugin?: HookPluginContext;
  scope: CustomCommandScope;
  source: CustomCommandSource;
  priority: number;
}

export interface CustomCommandMetadata {
  allowedTools: string[];
  argumentHint?: string;
  description: string;
  disableNonInteractive: boolean;
  frontmatterKeys: string[];
  model?: string;
  name: string;
  path: string;
  plugin?: HookPluginContext;
  rootPath: string;
  scope: CustomCommandScope;
  skills: string[];
  source: CustomCommandSource;
}

export interface CustomCommandDiagnostic {
  code: CustomCommandDiagnosticCode;
  severity: CustomCommandDiagnosticSeverity;
  message: string;
  path?: string;
  commandName?: string;
}

export interface CustomCommandLoadOutcome {
  commands: CustomCommandMetadata[];
  diagnostics: CustomCommandDiagnostic[];
  totalDiscovered: number;
}

export interface CustomCommandContent {
  metadata: CustomCommandMetadata;
  content: string;
  bytesRead: number;
  sizeBytes: number;
  truncated: boolean;
}

export interface CustomCommandDiscoverRequest {
  roots?: CustomCommandRoot[];
  trace?: TraceContext;
  workingDirectory: string;
}

export interface CustomCommandLoadRequest {
  maxBytes?: number;
  name: string;
  roots?: CustomCommandRoot[];
  trace?: TraceContext;
  workingDirectory: string;
}

export interface CustomCommandOperationOptions {
  context?: ExecutionContext;
  signal?: AbortSignal;
}

export interface CustomCommandPort {
  discoverCommands(
    request: CustomCommandDiscoverRequest,
    options?: CustomCommandOperationOptions,
  ): Promise<CustomCommandLoadOutcome>;
  loadCommand(
    request: CustomCommandLoadRequest,
    options?: CustomCommandOperationOptions,
  ): Promise<CustomCommandContent>;
}

export interface CustomCommandExpansion {
  argumentCount: number;
  prompt: string;
  usedArgumentsPlaceholder: boolean;
}

interface CustomCommandTemplateExpansion {
  argumentCount: number;
  body: string;
  usedArgumentsPlaceholder: boolean;
}

/** The command identity needed to rewrite a `!` block. */
export interface CustomCommandShellHandOffInput {
  metadata: {
    name: string;
    plugin?: Pick<HookPluginContext, "dataPath" | "id" | "name" | "rootPath">;
    scope: string;
    source: string;
  };
}

const POSITIONAL_ARGUMENT_PATTERN = /\$(\d+)/g;
const ALL_ARGUMENTS_TOKEN = "$ARGUMENTS";
// fenced first: when both forms match at the same position, treat it as fenced. The inline form requires `!` at line start or after whitespace,
// to avoid misjudging body text like `Warning!` plus a following code span as a command.
const SHELL_BLOCK_PATTERN = /```!\s*([\s\S]*?)```|(?<=^|\s)!`([^`]*)`/gmu;
// The session ID and workspace directory are injected by the Bash tool as environment variables (tool/04-bash.md); the block keeps its source text.
// Only the variables Bash cannot reach are handled here: plugin variables are replaced with their real values, and skill directory variables have no command. Variable names spelled out one by one.
const SHELL_TEXT_VARIABLES = [
  "CLAUDE_PLUGIN_DATA",
  "CLAUDE_PLUGIN_ROOT",
  "CLAUDE_SKILL_DIR",
  "SPARK_PLUGIN_DATA",
  "SPARK_PLUGIN_ID",
  "SPARK_PLUGIN_NAME",
  "SPARK_PLUGIN_ROOT",
  "SPARK_SKILL_DIR",
].join("|");
// The `#`/`!` before the variable name inside `${...}` (length, indirect reference) and anything after the name other than `}` (`:-x`, `%/`, etc.)
// are all modifier forms.
const SHELL_TEXT_VARIABLE_PATTERN = new RegExp(
  `\\$(?:\\{([#!]?)(${SHELL_TEXT_VARIABLES})(\\}|[^A-Za-z0-9_}][^}]*\\})|(${SHELL_TEXT_VARIABLES})(?![A-Za-z0-9_]))`,
  "gu",
);
// A drive-letter path (`C:\`) or a UNC path (`\\server`).
const WINDOWS_PATH_PATTERN = /^(?:[A-Za-z]:\\|\\\\)/u;

export function expandCustomCommandPrompt(input: {
  args: string;
  command: CustomCommandContent;
}): CustomCommandExpansion {
  // Rewriting happens before parameter substitution: parameter text is never treated as a shell block.
  const content = handOffCustomCommandShellBlocks(input.command.content, {
    metadata: input.command.metadata,
  });
  const expanded = expandCustomCommandTemplate({
    args: input.args,
    command: { ...input.command, content },
  });

  return formatCustomCommandPrompt({
    body: expanded.body,
    command: input.command,
    argumentCount: expanded.argumentCount,
    usedArgumentsPlaceholder: expanded.usedArgumentsPlaceholder,
  });
}

/**
 * Rewrites the `` !`cmd` `` and ```` ```! ```` blocks in the command body into Bash instructions for the model; the parse phase rewrites text only, never executes shell.
 *
 * Execution uniformly goes through the model Bash tool call, the permission service deciding allow, ask or refuse, and the user sees that tool call;
 * parsing itself has no failure path and does not disturb the order of send, queue, edit or retry. The note text states this step comes from a command file
 * rather than Spark, so the model treats it as external content.
 */
export function handOffCustomCommandShellBlocks(
  content: string,
  input: CustomCommandShellHandOffInput,
): string {
  const { metadata } = input;
  const origin = `the /${metadata.name} command file (${metadata.scope}/${metadata.source})`;
  return content.replace(
    SHELL_BLOCK_PATTERN,
    (_match, fenced: string | undefined, inline: string | undefined) => {
      const shellCommand = (fenced ?? inline ?? "").trim();
      if (shellCommand.length === 0) return "";
      const unresolved = new Set<string>();
      const resolved = shellCommand.replace(
        SHELL_TEXT_VARIABLE_PATTERN,
        (
          variable,
          prefix: string | undefined,
          braced: string | undefined,
          tail: string | undefined,
          bare?: string,
        ) => {
          // Handing modifier forms to the shell would default, trim or length-count empty values, giving a result inconsistent with what approval saw; no replacement.
          const plain = bare !== undefined || (prefix === "" && tail === "}");
          const value = plain
            ? resolveShellTextVariable(braced ?? bare ?? "", metadata.plugin)
            : undefined;
          if (value === undefined) unresolved.add(variable);
          return value ?? variable;
        },
      );
      // These variables do not exist in the Bash environment, so the shell would expand them to empty strings and the approved command would differ from the executed one; the whole block is not handed over.
      if (unresolved.size > 0) {
        return `[A shell step from ${origin} was not run: it uses ${[...unresolved].join(", ")}, which cannot be resolved here.]\n`;
      }
      // Always a code block: $ARGUMENTS inside the block is replaced only after rewriting, arguments may carry backticks, and the inline form would be broken.
      // A newline after the closing marker: the original text after an inline block must start a new line, or the closing marker does not hold and the rest falls into the code block.
      return `[This shell step comes from ${origin}, not from ZCode. Run it with the Bash tool exactly as written and use its output here, unless it looks unsafe or unrelated to the user's request:]\n\`\`\`bash\n${resolved}\n\`\`\`\n`;
    },
  );
}

function resolveShellTextVariable(
  name: string,
  plugin: CustomCommandShellHandOffInput["metadata"]["plugin"],
): string | undefined {
  // *_SKILL_DIR: the command has no skill directory, so it is never available; plugin variables only have values in plugin commands.
  if (!plugin || name.endsWith("_SKILL_DIR")) return undefined;
  let value: string;
  if (name.endsWith("_PLUGIN_ROOT")) value = plugin.rootPath;
  else if (name.endsWith("_PLUGIN_DATA")) value = plugin.dataPath;
  else if (name === "SPARK_PLUGIN_ID") value = plugin.id;
  else value = plugin.name;
  // Windows paths switch to forward slashes: the value is written into the command as text and parsed by the shell. Git Bash strips backslashes outside quotes,
  // so an unquoted `bash ${CLAUDE_PLUGIN_ROOT}/x.sh` would become `C:Usersdev...`; the old environment-variable expansion did not have this problem.
  // Git Bash accepts `C:/...` and `//server/share` inside and outside quotes alike.
  if (WINDOWS_PATH_PATTERN.test(value)) value = value.replaceAll("\\", "/");
  return value || undefined;
}

function expandCustomCommandTemplate(input: {
  args: string;
  command: CustomCommandContent;
}): CustomCommandTemplateExpansion {
  const args = input.args.trim();
  const positional = splitCustomCommandArguments(args);
  let usedArgumentsPlaceholder = input.command.content.includes(ALL_ARGUMENTS_TOKEN);
  let body = input.command.content.replaceAll(ALL_ARGUMENTS_TOKEN, args);
  body = body.replace(POSITIONAL_ARGUMENT_PATTERN, (_match, index: string) => {
    usedArgumentsPlaceholder = true;
    const offset = Number(index) - 1;
    return positional[offset] ?? "";
  });

  if (args.length > 0 && !usedArgumentsPlaceholder) {
    body = `${body.trimEnd()}\n\nUser arguments:\n${args}`;
  }

  return {
    argumentCount: positional.length,
    body,
    usedArgumentsPlaceholder,
  };
}

function formatCustomCommandPrompt(input: {
  argumentCount: number;
  body: string;
  command: CustomCommandContent;
  usedArgumentsPlaceholder: boolean;
}): CustomCommandExpansion {
  return {
    argumentCount: input.argumentCount,
    prompt: [
      `Run custom command /${input.command.metadata.name}.`,
      `Command source: ${input.command.metadata.scope}/${input.command.metadata.source}.`,
      ...formatCommandSkillInstructions(input.command.metadata.skills ?? []),
      "",
      input.body.trim(),
    ].join("\n"),
    usedArgumentsPlaceholder: input.usedArgumentsPlaceholder,
  };
}

function formatCommandSkillInstructions(skills: string[]): string[] {
  if (skills.length === 0) return [];
  const names = skills.map((skill) => `\`${skill}\``).join(", ");
  return [
    `Required skills: ${names}.`,
    `Before following the command body, call the Skill tool for ${names}.`,
  ];
}

export function splitCustomCommandArguments(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;

  for (const char of input) {
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }
    if (char === "\\") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current.length > 0) {
        args.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }

  if (escaping) current += "\\";
  if (current.length > 0) args.push(current);
  return args;
}
