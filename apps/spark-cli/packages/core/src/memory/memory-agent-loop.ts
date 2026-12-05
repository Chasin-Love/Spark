import { isAbsolute } from "node:path";

import type {
  ExecutionShellSelection,
  ModelInputMessage,
  Model,
  ModelRequest,
  ModelToolCall,
  ModelToolContract,
} from "@spark/contracts";

import {
  createRuntimeAssistantEntry,
  createRuntimeToolResultEntry,
  type RuntimeMessageEntry,
} from "../agent/message-history.js";
import { toolBatchModelEntries } from "../runtime/helpers/tool-result.js";
import { projectMessagesForModelMediaPolicy } from "../runtime/helpers/media-budget.js";
import {
  analyzeBashCommand,
  isBashCommandPermissionSafe,
} from "../tool/handlers/bash-command-parser.js";
import {
  isCmdShellReadOnlyCommand,
  mayExecuteThroughCmd,
} from "../tool/handlers/bash-cmd-readonly-policy.js";
import { isRuntimeReadOnlyBashCommand } from "../tool/handlers/bash-semantics.js";
import type { ToolRegistry } from "../tool/registry.js";
import type { ExecutableToolCall, ToolExecutionResult } from "../tool/types.js";
import { resolveContainedMemoryFilePath, resolveSafeMemoryFilePath } from "./memory-file-path.js";
import { auxiliaryModelOptions } from "../model/auxiliary-model-options.js";

export type MemoryAgentModelRequest = ModelRequest;

/** One round request given by the renderer: messages, tool catalog and the ToolSearch switch. */
export interface MemoryAgentRenderedRequest {
  messages: ModelInputMessage[];
  tools: ModelToolContract[];
  toolSearchEnabled: boolean;
}

export interface MemoryAgentLoopResult {
  entries: RuntimeMessageEntry[];
  turns: number;
}

export interface MemoryAgentToolPolicyInput {
  /**
   * The shell Memory executor actually uses to execute Bash; Bash judgment follows its syntax. It must be passed explicitly (pass undefined when uninitialized),
   * and omitting it would make the judgment silently fall back to Bash syntax, while the Windows executor may be cmd.exe.
   */
  bashShellSelection: ExecutionShellSelection | undefined;
  rootDir: string;
  toolCall: ModelToolCall;
  tools: readonly ModelToolContract[];
  workingDirectory: string;
  workspaceRoot: string;
}

export type MemoryAgentToolPolicyDecision = { allowed: true } | { allowed: false; reason: string };

const MEMORY_AGENT_READ_ONLY_TOOLS = new Set(["Read", "Grep", "Glob"]);
const MEMORY_AGENT_MISSING_RESULT = "Tool call returned no result";

/**
 * The loop of Memory Agents (Extraction, Dream). It shares the single-step kernel with Main and does not write another "tool result -> next request":
 * each round generates a request from entries with Main's renderer; calls that pass the Memory policy execute under Main's scheduling;
 * a batch of results becomes entries (tool result + batch attachments) with the same function Main uses to settle. See memory/README.md.
 */
export async function runMemoryAgentLoop(input: {
  abortSignal?: AbortSignal;
  /** The shell executeToolCalls uses to execute Bash, which must be the same one as the executor's. */
  bashShellSelection: ExecutionShellSelection | undefined;
  /** Initial entries: Main's provider entries plus the prompt. */
  entries: readonly RuntimeMessageEntry[];
  /** Main's renderer: generates a request from all entries each round. */
  renderRequest: (entries: readonly RuntimeMessageEntry[]) => MemoryAgentRenderedRequest;
  /** Main's scheduling and execution; it receives only calls that pass the Memory policy. */
  executeToolCalls: (
    toolCalls: ExecutableToolCall[],
    options: { abortSignal?: AbortSignal },
  ) => Promise<ToolExecutionResult[]>;
  /** Settles the batch hints declared by the read tools. */
  registry: Pick<ToolRegistry, "get">;
  maxTurns: number;
  model: Model;
  rootDir: string;
  workingDirectory: string;
  workspaceRoot: string;
}): Promise<MemoryAgentLoopResult> {
  const entries = [...input.entries];
  let turns = 0;

  for (; turns < input.maxTurns; turns += 1) {
    input.abortSignal?.throwIfAborted();
    const rendered = input.renderRequest(entries);
    // Projecting only at the Memory initial snapshot would miss media produced later by tools such as Read; every
    // provider request must run the same capability + budget policy.
    const mediaProjection = projectMessagesForModelMediaPolicy(
      rendered.messages,
      input.model.properties.inputFormat,
    );
    const request: ModelRequest = {
      abortSignal: input.abortSignal,
      messages: mediaProjection.messages,
      options: auxiliaryModelOptions(input.model),
      // The provider request of the Memory agent must keep Main's real tool catalog; execution permission is narrowed only at the tool-use boundary.
      tools: rendered.tools,
      toolSearchEnabled: rendered.toolSearchEnabled,
    };
    const response = await input.model.generateText(request);
    input.abortSignal?.throwIfAborted();

    const toolCalls = response.toolCalls ?? [];
    entries.push(createRuntimeAssistantEntry(response.text, toolCalls, response.reasoning));
    if (toolCalls.length === 0) {
      turns += 1;
      break;
    }

    const deniedReasons = new Map<string, string>();
    const allowedCalls: ExecutableToolCall[] = [];
    for (const toolCall of toolCalls) {
      const decision = evaluateMemoryAgentToolPolicy({
        bashShellSelection: input.bashShellSelection,
        rootDir: input.rootDir,
        toolCall,
        tools: rendered.tools,
        workingDirectory: input.workingDirectory,
        workspaceRoot: input.workspaceRoot,
      });
      if (decision.allowed) {
        allowedCalls.push({ id: toolCall.id, input: toolCall.input, name: toolCall.name });
      } else {
        deniedReasons.set(toolCall.id, decision.reason);
      }
    }
    const results =
      allowedCalls.length > 0
        ? await input.executeToolCalls(allowedCalls, { abortSignal: input.abortSignal })
        : [];
    const batch = toolBatchModelEntries(results, { registry: input.registry });
    const executedById = new Map(
      batch.toolResults.map((entry) => [entry.message.toolCallId, entry] as const),
    );
    // Tool results follow the declared order of the calls; a rejected call does not enter scheduling, and its rejection result is written in place.
    // Every tool_use must have a tool_result, otherwise the next request is rejected by the provider; when the executor gives no result, add an error result.
    for (const toolCall of toolCalls) {
      const deniedReason = deniedReasons.get(toolCall.id);
      entries.push(
        deniedReason === undefined
          ? (executedById.get(toolCall.id) ??
              createRuntimeToolResultEntry(
                toolCall.id,
                toolCall.name,
                MEMORY_AGENT_MISSING_RESULT,
                true,
              ))
          : createRuntimeToolResultEntry(toolCall.id, toolCall.name, deniedReason, true),
      );
    }
    entries.push(...batch.attachments);
  }

  return { entries, turns };
}

export function evaluateMemoryAgentToolPolicy(
  input: MemoryAgentToolPolicyInput,
): MemoryAgentToolPolicyDecision {
  const contract = input.tools.find((tool) => tool.name === input.toolCall.name);
  // Merging a catalog miss into a Memory permission rejection would stop an unregistered tool from first going through
  // No such tool error handling. This branch only closes the original call id, and does not enter the tool execution surface.
  if (!contract) return denyUnavailableMemoryAgentTool(input.toolCall.name);

  if (
    input.toolCall.name === "Agent" ||
    input.toolCall.name.startsWith("mcp__") ||
    contract.sideEffectScope === "network"
  )
    return denyMemoryAgentTool(input.rootDir);

  if (input.toolCall.name === "Write" || input.toolCall.name === "Edit") {
    return isContainedMarkdownMutation(input)
      ? { allowed: true }
      : denyMemoryAgentTool(input.rootDir);
  }

  if (input.toolCall.name === "Bash") {
    const command = stringProperty(input.toolCall.input, "command");
    if (
      command &&
      (isReadOnlyMemoryBash(command, input) || isContainedMarkdownBashRemoval(command, input))
    ) {
      return { allowed: true };
    }
    return denyMemoryAgentBash(input.rootDir);
  }

  if (MEMORY_AGENT_READ_ONLY_TOOLS.has(input.toolCall.name)) {
    return { allowed: true };
  }

  return denyMemoryAgentTool(input.rootDir);
}

function isContainedMarkdownMutation(input: MemoryAgentToolPolicyInput): boolean {
  const filePath = stringProperty(input.toolCall.input, "file_path");
  if (!filePath?.endsWith(".md")) return false;
  try {
    return (
      resolveSafeMemoryFilePath({
        filePath,
        rootDir: input.rootDir,
        workingDirectory: input.workingDirectory,
        workspaceRoot: input.workspaceRoot,
      }) !== undefined
    );
  } catch {
    return false;
  }
}

/**
 * The Memory executor runs in yolo mode without approval prompts, and this is the only gate. It used to judge read-only always by the Bash AST,
 * and when the session shell is CMD, `type # & python x.py` leaves only `type`, while cmd.exe would execute the command after &.
 * When execution goes through cmd.exe, use the same CMD read-only rules as the foreground; other shells (including the POSIX fallback /bin/sh,
 * where # is also a comment) keep the original Bash AST judgment, so the impact of this fix is not widened.
 */
function isReadOnlyMemoryBash(command: string, input: MemoryAgentToolPolicyInput): boolean {
  const context = {
    bashShellSelection: input.bashShellSelection,
    workingDirectory: input.workingDirectory,
    workspaceRoot: input.workspaceRoot,
  };
  return mayExecuteThroughCmd(input.bashShellSelection)
    ? isCmdShellReadOnlyCommand(command, context)
    : isRuntimeReadOnlyBashCommand(command, context);
}

function isContainedMarkdownBashRemoval(
  command: string,
  input: MemoryAgentToolPolicyInput,
): boolean {
  // Below, only the Bash AST can prove this is an rm: under cmd.exe `rm a.md # & python x.py` is parsed as just rm,
  // but the command after & would be executed, so it is not let through when it would run via cmd.exe.
  if (mayExecuteThroughCmd(input.bashShellSelection)) return false;
  const analysis = analyzeBashCommand(command);
  if (!isBashCommandPermissionSafe(analysis) || analysis.commands.length !== 1) return false;
  const invocation = analysis.commands[0];
  if (!invocation || invocation.argv[0] !== "rm") return false;
  if (invocation.redirects.length > 0 || invocation.envAssignments.length > 0) return false;

  let afterOptions = false;
  let pathCount = 0;
  for (const argument of invocation.argv.slice(1)) {
    if (!afterOptions) {
      if (argument === "--") {
        afterOptions = true;
        continue;
      }
      if (argument.startsWith("-")) {
        if (argument === "--recursive" || /^-[a-zA-Z]*[rR]/u.test(argument)) return false;
        continue;
      }
    }
    if (/[*?[]/u.test(argument)) return false;
    if (!isAbsolute(argument) || !argument.endsWith(".md")) return false;
    if (resolveContainedPath(argument, input) === undefined) return false;
    pathCount += 1;
  }
  return pathCount > 0;
}

function resolveContainedPath(
  filePath: string,
  input: Pick<MemoryAgentToolPolicyInput, "rootDir" | "workingDirectory" | "workspaceRoot">,
): string | undefined {
  try {
    return resolveContainedMemoryFilePath({
      filePath,
      rootDir: input.rootDir,
      workingDirectory: input.workingDirectory,
      workspaceRoot: input.workspaceRoot,
    });
  } catch {
    return undefined;
  }
}

function stringProperty(value: unknown, property: string): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const propertyValue = (value as Record<string, unknown>)[property];
  return typeof propertyValue === "string" ? propertyValue : undefined;
}

// A rejection result enters the next provider request, so the fixed wording for Bash and other tools must be distinguished per the baseline.
function denyMemoryAgentBash(rootDir: string): MemoryAgentToolPolicyDecision {
  return {
    allowed: false,
    reason: `Only read-only shell commands and rm with all paths inside ${rootDir} are permitted in this context (ls, find, grep, cat, stat, wc, head, tail, and similar)`,
  };
}

function denyMemoryAgentTool(rootDir: string): MemoryAgentToolPolicyDecision {
  return {
    allowed: false,
    reason: `only Read, Grep, Glob, read-only Bash, and Edit/Write within ${rootDir} are allowed`,
  };
}

function denyUnavailableMemoryAgentTool(toolName: string): MemoryAgentToolPolicyDecision {
  return {
    allowed: false,
    reason: `<tool_use_error>Error: No such tool available: ${toolName}</tool_use_error>`,
  };
}
