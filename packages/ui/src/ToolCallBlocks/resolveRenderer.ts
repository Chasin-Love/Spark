import { SessionToolCallBlock, isSessionToolName } from "@/ToolCallBlocks/session/contract.js";
// ============================================================
// Tool card renderer registry: tool identity -> concrete renderer component
// ============================================================
// Split out of ToolCallBlocks.tsx: this table grows linearly with tool kinds, and stacked with renderContext assembly
// ToolCallBlocks.tsx crossed oxlint max-lines(400) (rows.ts -> toolDisplay.ts is the same precedent).
// This file does pure dispatch only, no JSX, no context assembly; ToolCallBlocks.tsx depends on it one-way.

import { EditToolCallBlock } from "@/ToolCallBlocks/renderers/edit.js";
import { AgentToolCallBlock } from "@/ToolCallBlocks/renderers/agent.js";
import { CreateWorkflowToolCallBlock } from "@/ToolCallBlocks/renderers/create-workflow.js";
import { EscalateToolCallBlock } from "@/ToolCallBlocks/renderers/escalate.js";
import { EvalWorkflowSnippetToolCallBlock } from "@/ToolCallBlocks/renderers/eval-workflow-snippet.js";
import { ExecuteToolCallBlock } from "@/ToolCallBlocks/renderers/execute.js";
import { FallbackToolCallBlock } from "@/ToolCallBlocks/renderers/fallback.js";
import { GetWorkflowRunToolCallBlock } from "@/ToolCallBlocks/renderers/get-workflow-run.js";
import { ListModelsToolCallBlock } from "@/ToolCallBlocks/renderers/list-models.js";
import { ListSavedWorkflowsToolCallBlock } from "@/ToolCallBlocks/renderers/list-saved-workflows.js";
import { ListWorkflowRunsToolCallBlock } from "@/ToolCallBlocks/renderers/list-workflow-runs.js";
import { ResumeWorkflowRunToolCallBlock } from "@/ToolCallBlocks/renderers/resume-workflow-run.js";
import { ResolveWorkflowQuestionToolCallBlock } from "@/ToolCallBlocks/renderers/resolve-workflow-question.js";
import { SaveWorkflowToolCallBlock } from "@/ToolCallBlocks/renderers/save-workflow.js";
import {
  isEscalateToolCall,
  isEvalWorkflowSnippetToolCall,
  isGetWorkflowRunToolCall,
  isListModelsToolCall,
  isListSavedWorkflowsToolCall,
  isListWorkflowRunsToolCall,
  isResolveWorkflowQuestionToolCall,
  isResumeWorkflowRunToolCall,
  isSaveWorkflowToolCall,
} from "@/lib/workflowToolNames.js";
import { CuaToolCallBlock, isCuaToolCall } from "@/ToolCallBlocks/renderers/cua.js";
import { GoalToolCallBlock } from "@/ToolCallBlocks/renderers/goal.js";
import { NodeReplToolCallBlock } from "@/ToolCallBlocks/renderers/node-repl.js";
import { McpToolCallBlock, readMcpToolPresentation } from "@/ToolCallBlocks/renderers/mcp.js";
import { PlanGuidanceToolCallBlock } from "@/ToolCallBlocks/renderers/plan-guidance.js";
import { ReadToolCallBlock } from "@/ToolCallBlocks/renderers/read.js";
import { ReadSessionContextToolCallBlock } from "@/ToolCallBlocks/renderers/read-session-context.js";
import { RespondToCoordinatorToolCallBlock } from "@/ToolCallBlocks/renderers/respond-to-coordinator.js";
import { WebFetchToolCallBlock } from "@/ToolCallBlocks/renderers/web-fetch.js";
import { SearchToolCallBlock, ToolSearchToolCallBlock } from "@/ToolCallBlocks/renderers/search.js";
import { SendMessageToolCallBlock } from "@/ToolCallBlocks/renderers/send-message.js";
import { SkillToolCallBlock } from "@/ToolCallBlocks/renderers/skill.js";
import { SubmitResultToolCallBlock } from "@/ToolCallBlocks/renderers/submit-result.js";
import { SwitchModeToolCallBlock } from "@/ToolCallBlocks/renderers/switch-mode.js";
import { TaskOutputToolCallBlock } from "@/ToolCallBlocks/renderers/task-output.js";
import { TaskStopToolCallBlock } from "@/ToolCallBlocks/renderers/task-stop.js";
import { TodoToolCallBlock } from "@/ToolCallBlocks/renderers/todo.js";
import { AskQuestionToolCallBlock } from "@/ToolCallBlocks/renderers/ask-question.js";
import { resolveToolCallIdentity } from "@/lib/toolIdentity.js";
import type { ToolCallBlockRenderContext } from "@/ToolCallBlocks/shared.js";

export function resolveToolCallRenderer(context: ToolCallBlockRenderContext) {
  if (isCuaToolCall(context.toolCallNode.toolCall)) {
    return CuaToolCallBlock;
  }

  const identity = resolveToolCallIdentity(context.toolCallNode.toolCall);

  // Tool catalog queries only reuse the search card; the search family is unchanged, avoiding aggregation as Explore content search.
  const toolCall = context.toolCallNode.toolCall;
  const toolName = toolCall.toolName ?? toolCall.kind;
  if (isSessionToolName(toolName)) return SessionToolCallBlock;
  // Argument generation and mid-way stop have not been through execution normalization, so Local names must reuse the same card and copy.
  if (toolName === "ToolSearch" || toolName === "LocalToolSearch") {
    return ToolSearchToolCallBlock;
  }

  // The two reusable-workflow tools dispatch by **tool name** first, deliberately ahead of family. Two reasons:
  // they are not in shared's known-tool table today (identity falls back to unknown and would land in the raw JSON fallback card);
  // and if they are ever registered into the `workflow` family, that branch's fallback below would render them as CreateWorkflow cards.
  // Judging by name first makes both worlds work.
  if (isSaveWorkflowToolCall(context.toolCallNode.toolCall)) {
    return SaveWorkflowToolCallBlock;
  }
  if (isListSavedWorkflowsToolCall(context.toolCallNode.toolCall)) {
    return ListSavedWorkflowsToolCallBlock;
  }

  // The three observational workflow tools dispatch by name the same way, also ahead of family: they are not in the known-tool table (identity
  // falls back to unknown -> raw JSON fallback card), and the workflow family's fallback is the CreateWorkflow card -
  // judging by name first makes both the "before registration / after registration" worlds work (same reason as workflowToolNames).
  if (isGetWorkflowRunToolCall(context.toolCallNode.toolCall)) {
    return GetWorkflowRunToolCallBlock;
  }
  if (isListWorkflowRunsToolCall(context.toolCallNode.toolCall)) {
    return ListWorkflowRunsToolCallBlock;
  }
  if (isEvalWorkflowSnippetToolCall(context.toolCallNode.toolCall)) {
    return EvalWorkflowSnippetToolCallBlock;
  }
  // The ResumeWorkflowRun resume entry dispatches by name the same way (same reason: not in the known-tool table, and the workflow family
  // fallback is the CreateWorkflow card - the resume card must claim its own name before family).
  if (isResumeWorkflowRunToolCall(context.toolCallNode.toolCall)) {
    return ResumeWorkflowRunToolCallBlock;
  }
  // The model catalog dispatches by name the same way: without claiming it by name,
  // the fallback card would spread the model-facing `<models>` text, every line starting with a providerId, verbatim into the chat area.
  if (isListModelsToolCall(context.toolCallNode.toolCall)) {
    return ListModelsToolCallBlock;
  }

  // The two escalation Q&A tools dispatch by name the same way, also ahead of family: they are not in the known-tool table (identity falls back to
  // unknown -> raw JSON fallback card), and the workflow family's fallback is the CreateWorkflow card - judging by name first makes
  // both "before registration / after registration" worlds work. `escalate` (a sub-agent asks) and `ResolveWorkflowQuestion`
  // (the main agent answers) have completely different cards; each claims its own name.
  if (isEscalateToolCall(context.toolCallNode.toolCall)) {
    return EscalateToolCallBlock;
  }
  if (isResolveWorkflowQuestionToolCall(context.toolCallNode.toolCall)) {
    return ResolveWorkflowQuestionToolCallBlock;
  }

  // The host Node REPL also registers via MCP, so it likewise carries the mcp_tool presentation.
  // If the generic MCP dispatch ran first, it would swallow dedicated interactions like code, error stacks and artifacts.
  // First keep the Node REPL renderer by trusted tool identity, then let the rest of MCP use the generic presentation.
  if (identity.family === "node-repl") {
    return NodeReplToolCallBlock;
  }
  if (readMcpToolPresentation(context)) {
    return McpToolCallBlock;
  }

  // Tool names are already a fixed set. Continuing to regex-scan kind/title would
  // mistake the Write in TodoWrite for a file write. Here we resolve the fixed tool identity first, then dispatch by family;
  // Spark's historically projected tool forms are handled uniformly by the identity resolver.
  switch (identity.family) {
    case "plan-guidance":
      return PlanGuidanceToolCallBlock;
    case "agent":
      return AgentToolCallBlock;
    case "todo":
      return TodoToolCallBlock;
    case "ask-user-question":
      return AskQuestionToolCallBlock;
    case "message":
      return identity.toolName === "RespondToCoordinator"
        ? RespondToCoordinatorToolCallBlock
        : SendMessageToolCallBlock;
    case "task-control":
      return identity.toolName === "TaskOutput" ? TaskOutputToolCallBlock : TaskStopToolCallBlock;
    case "skill":
      return SkillToolCallBlock;
    case "workflow":
      // Dispatch within a family by tool name (the `message` family's precedent for RespondToCoordinator):
      // the two workflow tool cards are completely different - one is script/graph, the other the actor's submitted result.
      return identity.toolName === "submit_result"
        ? SubmitResultToolCallBlock
        : CreateWorkflowToolCallBlock;
    case "session-context":
      return ReadSessionContextToolCallBlock;
    case "file-read":
      return ReadToolCallBlock;
    case "file-write":
      return EditToolCallBlock;
    case "switch-mode":
      return SwitchModeToolCallBlock;
    case "web-fetch":
      return WebFetchToolCallBlock;
    case "search":
      return SearchToolCallBlock;
    case "shell":
      return ExecuteToolCallBlock;
    case "goal":
      return GoalToolCallBlock;
    default:
      return FallbackToolCallBlock;
  }
}
