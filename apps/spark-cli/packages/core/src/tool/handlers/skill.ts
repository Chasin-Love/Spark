// ============================================================
// Skill Tool Handler
// ============================================================

import {
  CoreErrorType,
  SkillInputJsonSchema,
  SkillInputSchema,
  SkillOutputJsonSchema,
  SkillOutputSchema,
  createCoreError,
  DYNAMIC_WORKFLOW_SKILL_NAME,
  SkillNotFoundError,
  type SkillContent,
  type SkillPort,
  type SkillRuntimeInput,
} from "@spark/contracts";
import { levenshteinDistance } from "../levenshtein.js";
import type {
  DynamicWorkflowToolSurfaceDeferral,
  ToolEntry,
  ToolExecutionContext,
  ToolHandler,
  ToolHandlerFailure,
  ToolInputValidationResult,
} from "../types.js";

/** The default byte cap of a skill body; the excess is trimmed from the tail by the adapter. */
export const MAX_SKILL_BYTES = 100_000;

/**
 * The byte cap of the `dynamic-workflows` skill (docs/dynamic-workflow/authoring.md "The skill").
 * Relaxed 2026-09-30: this skill had been pinned at 100 000 since 09-22, each new feature forcing existing guidance to be cut first.
 * The match criterion is the name in the request, the same one the skill gate recognizes (workflow-skill-gate.ts).
 */
export const WORKFLOW_SKILL_MAX_BYTES = 200_000;

/** Headroom for the result shell (`<skill_content>` tag, title, Base directory line); the tool-level budget must hold it. */
export const SKILL_RESULT_WRAPPER_BYTES = 4_096;

/** `skill` is empty once whitespace is stripped. */
const SKILL_INVALID_FORMAT_CODE = 1;
/** Still not found after re-reading the directory. */
const SKILL_UNKNOWN_CODE = 2;
/** The maximum edit distance for near-name suggestions. */
const SKILL_SUGGESTION_MAX_DISTANCE = 2;

/**
 * The hint placed before `<skill_content>` when an onDemand session loads the `dynamic-workflows` skill before activation.
 * （docs/dynamic-workflow/launch.md「On demand: activation」）。
 *
 * Fix reason: under onDemand the skill still sits in the list (the `/workflow` `skills:` preload must read it), and a user saying only in prose
 * "do X with a workflow" makes the model load it; the body demands a named workflow must call CreateWorkflow, while the ten workflow tools are not
 * registered before activation - the model stalls, or quietly switches to Agent, and the user never learns to send `/workflow`.
 *
 * Why it lives in the Skill result: only the call that truly loads this skill pays these tokens; sessions that never mention workflows keep tool declarations,
 * system prompt and skill list byte-for-byte unchanged. The `/workflow` command path cannot read it: the command's activation happens at expansion, earlier than the `skills:`
 * preload, when the probe is already false. A prose request is still not an activation trigger; this only informs, never activates.
 */
export const DYNAMIC_WORKFLOW_TOOLS_DEFERRED_NOTICE =
  "Note: the workflow tools (CreateWorkflow and the others this skill names) were not enabled in this session at the moment this skill was loaded, so the instructions below cannot be followed yet. Do not try to call those tools, and do not stand in for a workflow with the Agent tool. Tell the user, in the user's language, to send a message that starts with `/workflow` to enable workflows in this session; the tools appear after that.";

/**
 * The hint for child runtimes (Agent subagents, `/expert` and other workflow child sessions). Fix reason (review CR-01): a child runtime's
 * tool surface is carried over from the parent config at creation; it has no `/workflow` entry, and a command sent in the parent session will not make the tool appear in this already-
 * running child session. The paragraph above is an undeliverable recovery step here, so it is only told "workflows cannot run here; report the limit
 * to the parent agent", and the parent session, which owns the command entry, relays it to the user.
 */
export const DYNAMIC_WORKFLOW_TOOLS_DEFERRED_SUBAGENT_NOTICE =
  "Note: the workflow tools (CreateWorkflow and the others this skill names) are not available in this child agent session and will not become available in it, so the instructions below cannot be followed here. Do not try to call those tools, and do not stand in for a workflow with the Agent tool. Report this limitation in your result to the parent agent: workflows can only be started from the main session, after the user sends a message there that starts with `/workflow`.";

/** Non-activated form -> hint; `none` has no hint. */
const DEFERRED_NOTICE_BY_DEFERRAL: Record<DynamicWorkflowToolSurfaceDeferral, string> = {
  none: "",
  session: DYNAMIC_WORKFLOW_TOOLS_DEFERRED_NOTICE,
  subagent: DYNAMIC_WORKFLOW_TOOLS_DEFERRED_SUBAGENT_NOTICE,
};

/** The tool-level result budget is static, so it takes the largest body cap plus the shell and the longer non-activated hint. */
const MAX_SKILL_RESULT_BYTES =
  WORKFLOW_SKILL_MAX_BYTES +
  SKILL_RESULT_WRAPPER_BYTES +
  Math.max(
    Buffer.byteLength(DYNAMIC_WORKFLOW_TOOLS_DEFERRED_NOTICE, "utf8"),
    Buffer.byteLength(DYNAMIC_WORKFLOW_TOOLS_DEFERRED_SUBAGENT_NOTICE, "utf8"),
  );

function skillMaxBytes(skill: string): number {
  return skill === DYNAMIC_WORKFLOW_SKILL_NAME ? WORKFLOW_SKILL_MAX_BYTES : MAX_SKILL_BYTES;
}

export const skillHandler: ToolHandler = async (input, context) => {
  const { skill } = SkillInputSchema.parse(input) as SkillRuntimeInput;
  const skillPort = context.skillPort;

  if (!skillPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "SkillPort is not configured for Skill tool",
      {
        context: {
          toolCallId: context.toolCallId,
          toolName: "Skill",
        },
        recoverable: false,
      },
    );
  }

  let loaded: SkillContent;
  try {
    loaded = await skillPort.loadSkill(
      {
        name: skill,
        workingDirectory: context.workingDirectory,
        maxBytes: skillMaxBytes(skill),
        trace: skillTrace(context),
      },
      { signal: context.abortSignal },
    );
  } catch (error) {
    // Fix reason: a missing skill used to return `Skill not found: X` without <tool_use_error>. It is a predictable input error;
    // it now returns a failure wrapped by the executor, naming the closest match in the directory. Decidable only after the port re-reads the directory, so it converts in the handler.
    if (!(error instanceof SkillNotFoundError)) throw error;
    return unknownSkillFailure(skill, skillPort, context);
  }

  context.recordSkillTelemetryMetadata?.({
    name: loaded.metadata.name,
    ...(loaded.metadata.qualifiedName ? { qualifiedName: loaded.metadata.qualifiedName } : {}),
    ...(loaded.metadata.pluginId ? { pluginId: loaded.metadata.pluginId } : {}),
    source: loaded.metadata.source,
  });

  // The match criterion is the name in the request, the same one the byte cap and the skill gate recognize; no hint is added when the probe is absent.
  const deferredNotice =
    skill === DYNAMIC_WORKFLOW_SKILL_NAME
      ? DEFERRED_NOTICE_BY_DEFERRAL[context.getDynamicWorkflowToolSurfaceDeferral?.() ?? "none"]
      : "";

  return [
    deferredNotice,
    `<skill_content name="${loaded.metadata.name}">`,
    `# Skill: ${loaded.metadata.name}`,
    "",
    expandSkillContextVariables(loaded.content, loaded.baseDirectory),
    "",
    `Base directory for this skill: ${loaded.baseDirectory}`,
    "Relative paths in this skill are relative to this base directory.",
    loaded.truncated ? "[Skill content truncated]" : "",
    "</skill_content>",
  ]
    .filter((line) => line.length > 0)
    .join("\n");
};

function skillTrace(context: ToolExecutionContext) {
  return {
    traceId: context.traceId,
    spanId: context.spanId,
    parentSpanId: context.parentSpanId,
    sessionId: context.sessionId,
    turnId: context.turnId,
  };
}

async function unknownSkillFailure(
  skill: string,
  skillPort: SkillPort,
  context: ToolExecutionContext,
): Promise<ToolHandlerFailure> {
  // Suggestions are only supplementary: a directory-read failure reports not-found alone.
  const outcome = await skillPort
    .discoverSkills(
      { workingDirectory: context.workingDirectory, trace: skillTrace(context) },
      { signal: context.abortSignal },
    )
    .catch(() => undefined);
  // Candidates in directory order: display name first (a plugin skill's is the qualified name), then short name; ties go to the earlier entry.
  const candidates = (outcome?.skills ?? []).flatMap((metadata) =>
    metadata.qualifiedName && metadata.qualifiedName !== metadata.name
      ? [metadata.qualifiedName, metadata.name]
      : [metadata.name],
  );
  let suggestion: string | undefined;
  let bestDistance = SKILL_SUGGESTION_MAX_DISTANCE + 1;
  for (const candidate of candidates) {
    // A same-named entry sits in the directory yet the port still cannot find it (the file was just deleted while the body was being read, etc.): do not suggest that same name.
    if (candidate === skill) continue;
    if (Math.abs(candidate.length - skill.length) > SKILL_SUGGESTION_MAX_DISTANCE) continue;
    const distance = levenshteinDistance(skill, candidate);
    if (distance < bestDistance) {
      bestDistance = distance;
      suggestion = candidate;
    }
  }
  return {
    result: false,
    errorCode: SKILL_UNKNOWN_CODE,
    message: suggestion
      ? `Unknown skill: ${skill}. Did you mean ${suggestion}?`
      : `Unknown skill: ${skill}`,
  };
}

function validateSkillInput(input: unknown): ToolInputValidationResult {
  const skill = (input as { skill?: unknown } | undefined)?.skill;
  if (typeof skill === "string" && skill.trim() === "") {
    return {
      result: false,
      errorCode: SKILL_INVALID_FORMAT_CODE,
      message: `Invalid skill format: ${skill}`,
    };
  }
  return { result: true };
}

function expandSkillContextVariables(content: string, baseDirectory: string): string {
  // A definite current-skill directory exists only after the Skill tool loads, so variable substitution is confined to here.
  return content.replace(/\$\{(CLAUDE_SKILL_DIR|SPARK_SKILL_DIR)\}/gu, baseDirectory);
}

export const skillToolEntry: ToolEntry = {
  capability: "Load local skill instructions into the current session context",
  metadata: {
    name: "Skill",
    // The description lists only supported capabilities: no fork/background skills, no directory-scoped skill names.
    description: `Invoke a skill.

A skill is a packaged set of instructions the user or project has set up for a particular kind of task (deploy steps, a review checklist, a repo-specific workflow). Available skills appear in a system-reminder listing with one-line descriptions. When the task at hand is one a listed skill covers, call this tool first — the skill's instructions load into the turn for you to follow in place of your default approach. Users may also ask for one by name (\`/<name>\`, or "slash command"); that's a request to invoke it.

- \`skill\`: exact name from the listing, no leading slash. Plugin skills use \`plugin:skill\`.
- \`args\`: optional arguments to pass through.

Only names from the listing (or that the user typed explicitly) are valid. Built-in CLI commands (\`/help\`, \`/clear\`, …) aren't skills. If a \`<command-name>\` block is already present this turn, the skill is loaded — follow it directly rather than calling again.
`,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 30000,
    maxOutputBytes: MAX_SKILL_RESULT_BYTES,
    sideEffectScope: "session",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: skillHandler,
  validateInput: validateSkillInput,
  inputSchema: SkillInputJsonSchema,
  outputSchema: SkillOutputJsonSchema,
  runtimeInputSchema: SkillInputSchema,
  runtimeOutputSchema: SkillOutputSchema,
  permission: {
    permission: "skill",
    reason: "Skill loads local instructions into session context",
    riskLevel: "low",
    sideEffectScope: "session",
    needsApproval: false,
    patternSources: ["toolName"],
    alwaysAllowPatternSources: ["toolName"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: MAX_SKILL_RESULT_BYTES,
    maxModelBytes: MAX_SKILL_RESULT_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: MAX_SKILL_RESULT_BYTES,
      direction: "head",
    },
  },
  timeout: {
    defaultMs: 30000,
    maxMs: 30000,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    cleanup: "none",
    userVisibleMessage: "Skill loading was cancelled before content was returned",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
