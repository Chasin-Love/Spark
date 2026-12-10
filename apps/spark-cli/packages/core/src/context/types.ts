// ============================================================
// Context Builder Types
// ============================================================

import type {
  EnvInfo,
  Model,
  ModelInputMessage,
  ProjectContext,
  ResolvedUserInstructions,
  SkillLoadOutcome,
  UserInstructionsOptions,
} from "@spark/contracts";
import type { AutoCompactPolicyConfig } from "../compact/index.js";
import type { AgentProfile } from "../subagent/profile.js";

export type {
  EnvInfo,
  PackageManager,
  ProjectContext,
  ProjectType,
  ResolvedUserInstructionSource,
  ResolvedUserInstructions,
  UserInstructionsOptions,
} from "@spark/contracts";

// -----------------------------------------------
// Context Source
// -----------------------------------------------

export type ContextSource =
  | "cli_prefix" // CLI / product identity prefix
  | "identity" // Agent base description
  | "env_info" // Environment information (cwd, platform, git repo boolean)
  | "session_context" // git snapshot context
  | "model" // Current execution model identity
  | "tools" // Tool definitions
  | "request_user_context" // The request-level user context provider-visible combined block
  | "repo_map" // Ranked workspace orientation map, built once per session
  | "memory" // Long-term memory read path
  | "current_date" // Current date
  | "custom_system_prompt" // Custom stable system body
  | "workflow_actor_identity" // Dynamic workflow subagent identity: contract + persona overlay
  | "subagent_agent_prompt" // Subagent-specific identity/task prompt
  | "subagent_notes" // Generic operating reminders for subagents
  | "dynamic_behavior" // Dynamic behavior boundaries
  | "session_guidance" // Guidance on the built-in capabilities currently available
  | "context_management" // Long-context management hints
  | "finishing_work" // Wrap-up: do not stop while work is still owed
  | "memory_notes" // Rules for trading off memory saving against notes
  | "total_tokens" // The fixed token budget line
  | "desktop_context"; // Spark Desktop rendering and interaction protocol

export type ContextInjectionTarget = "system" | "meta_user";

export type ContextCacheHint = "stable" | "dynamic";

export type PresentationSurface = "terminal" | "zcode_desktop";

// -----------------------------------------------
// Context Section
// -----------------------------------------------

export interface ContextSection {
  name: string; // Human-readable section name
  source: ContextSource; // Source identifier
  injectionTarget: ContextInjectionTarget; // Injection position
  cacheHint: ContextCacheHint; // Cache stability hint
  chars: number; // Character count
  tokens: number; // Estimated token count
  content: string; // Full content
  preview: string; // Preview of the first 100 characters
  /** The per-file blocks of request_user_context; the instruction-change announcement compares against them.*/
  instructionFiles?: InstructionFile[];
}

/** One file block in an instruction announcement: `Contents of <path> (<type>):`, a blank line, then the body (already trimmed).*/
export interface InstructionFile {
  path: string;
  type: string;
  body: string;
  /** The sha256 of the body; computed once when the file is built (createInstructionFile), and the comparison before a request uses it directly.*/
  hash: string;
}

export type InstructionRefreshReason = "session_start" | "compaction";

/**
 * context_prefix records the already-announced files saved in runtime metadata (not sent to the provider).
 * One without a reason is a full announcement; one with a reason is an increment, and files contains only changed or newly added files.
 */
export interface InstructionAnnouncement {
  files: { path: string; type: string; hash: string }[];
  removed?: string[];
  reason?: InstructionRefreshReason;
}

export type ContextMetaUserAttachmentSource = "context_prefix" | "session_context";

export interface ContextMetaUserAttachment {
  source: ContextMetaUserAttachmentSource;
  content: string;
  /** Only context_prefix has it: the instruction files that make up content.*/
  files?: InstructionFile[];
}

// -----------------------------------------------
// Context Build Result
// -----------------------------------------------

export interface ContextBuildResult {
  sections: ContextSection[];
  totalChars: number;
  totalTokens: number;
  systemMessages: ModelInputMessage[]; // ContextBuilder only assembles system messages
  metaUserAttachments: ContextMetaUserAttachment[]; // A meta user body not wrapped in <system-reminder>
}

export interface OutputStylePromptConfig {
  name: string;
  prompt: string;
  keepCodingInstructions?: boolean;
}

// -----------------------------------------------
// Context Builder Config
// -----------------------------------------------

export interface ContextBuilderConfig {
  workingDirectory: string;
  additionalDirectories?: readonly string[];
  envInfo: EnvInfo;
  /** The execution target of the current step; it does not enter the Context Source or the persisted environment snapshot.*/
  model?: Model;
  /** Whether the execution model goes through MCS; when false, the Harness rephrases the `<system-reminder>` channel. Defaults to MCS.*/
  midConversationSystem?: boolean;
  presentationSurface?: PresentationSurface;
  genUiOutputDirectory?: string;
  currentDate?: string;
  userInstructions?: ResolvedUserInstructions;
  projectContext?: ProjectContext;
  memoryRoot?: string;
  memoryIndexContent?: string;
  /** Idea 1: the session's workspace orientation map text, built once at context initialization; rendered as a stable meta_user section. */
  repoMapText?: string;
  /** The skill directory at session start: it only decides the skill guidance wording in the system prompt; the list is rendered by the skills_listing collector.*/
  skills?: SkillLoadOutcome;
  agentProfiles?: readonly AgentProfile[];
  embeddedSearchEnabled?: boolean;
  customSystemPrompt?: string;
  /**
   * The identity input of a dynamic workflow subagent (workflow child). When present it takes the builder's third path:
   * base segments (CLI prefix, safety line, Harness, memory) + the workflow subagent contract + the persona overlay,
   * rather than replacing the whole thing like `customSystemPrompt`. Mutually exclusive with `customSystemPrompt`.
   */
  workflowActor?: WorkflowActorContext;
  outputStyle?: OutputStylePromptConfig;
  compact?: AutoCompactPolicyConfig;
  guidanceToolNames?: readonly string[];
  /** The runtime's token budget reminder switch; when on, the system ends with a fixed budget line. Off by default.*/
  totalTokensReminder?: boolean;
}

/**
 * The identity input of a workflow subagent: the effective name (absent if anonymous) and the persona system prompt written by the author (may be absent).
 * No tool tiers: every subagent has the full working toolset, and the contract is a single piece of text.
 */
export interface WorkflowActorContext {
  name?: string;
  persona?: string;
}

export type ContextUserInstructionsRequest = UserInstructionsOptions;
