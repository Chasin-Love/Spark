// ============================================================
// Context Source Port - host/workspace context boundary
// ============================================================

import type { ExecutionContext, TraceContext } from "../tracing/tracer.js";

export interface EnvInfo {
  cwd: string;
  platform: string;
  shell: string;
  osVersion: string;
  nodeVersion: string;
  // The executing model is not an environment fact; only the Model of the current model step can provide it at Prompt render time.
  isGitRepository?: boolean;
  gitBranch?: string;
  gitMainBranch?: string;
  gitUser?: string;
  gitStatus?: "clean" | "dirty" | "not_repo";
  gitStatusLines?: string[];
  recentCommits?: string[];
}

/**
 * The Git facts for session context; no cwd, shell or other host environment.
 * isGitRepository comes from walking up the directory real path (links resolved, same as git) looking for `.git` - always a definite answer, no git process started.
 */
export type GitContext = Pick<
  EnvInfo,
  | "isGitRepository"
  | "gitBranch"
  | "gitMainBranch"
  | "gitUser"
  | "gitStatus"
  | "gitStatusLines"
  | "recentCommits"
>;

export interface UserInstructionsOptions {
  workingDirectory: string;
  projectRoot?: string;
  priorityFiles?: string[];
  maxBytes?: number;
}

export type UserInstructionSourceScope = "user" | "workspace";

export interface ResolvedUserInstructionSource {
  scope: UserInstructionSourceScope;
  filePath: string;
  fileName: string;
  content: string;
  bytesRead: number;
  sizeBytes: number;
  truncated: boolean;
}

export interface ResolvedUserInstructions {
  filePath: string;
  fileName: string;
  content: string;
  bytesRead: number;
  sizeBytes: number;
  truncated: boolean;
  sources?: ResolvedUserInstructionSource[];
}

export type ProjectType = "node" | "python" | "rust" | "go" | "java" | "unknown";
export type PackageManager = "npm" | "yarn" | "pnpm" | "bun";

export interface ProjectContext {
  type: ProjectType;
  packageManager?: PackageManager;
  scripts?: Record<string, string>;
  buildFiles?: string[];
}

export interface ContextSourceRequest {
  workingDirectory: string;
  currentDate?: string;
  effectiveShellDisplayName?: string;
  envInfo?: EnvInfo;
  userInstructions?: UserInstructionsOptions;
  projectContext?: ProjectContext;
  trace?: TraceContext;
}

export interface ContextSourceDiagnostic {
  code: string;
  message: string;
  path?: string;
}

/**
 * The instruction file exists but cannot be read (permissions, locking, I/O error); path names it. A file that does not exist gets no such diagnostic.
 * Callers use it to tell "unreadable" from "deleted", keeping the already-announced content for the former.
 */
export const CONTEXT_SOURCE_INSTRUCTIONS_READ_FAILED = "user_instructions_read_failed";

export interface ContextSourceSnapshot {
  workingDirectory: string;
  envInfo: EnvInfo;
  currentDate?: string;
  userInstructions?: ResolvedUserInstructions;
  projectContext?: ProjectContext;
  diagnostics: ContextSourceDiagnostic[];
}

export interface ContextSourceResolveOptions {
  signal?: AbortSignal;
  context?: ExecutionContext;
}

export interface ContextSourcePort {
  // Reads only the current host environment; does not reload instructions, Skills or session-start Git details.
  resolveEnvironment(
    request: Pick<ContextSourceRequest, "workingDirectory" | "effectiveShellDisplayName" | "trace">,
    options?: ContextSourceResolveOptions,
  ): Promise<EnvInfo>;
  // Reads only the Git session context of the current directory. Decided once per context window: called when the pre-request history has neither session_context
  // nor a date, or when the compaction retained segment has no session_context.
  resolveGitContext(
    request: Pick<ContextSourceRequest, "workingDirectory" | "trace">,
    options?: ContextSourceResolveOptions,
  ): Promise<GitContext>;
  resolveContextSources(
    request: ContextSourceRequest,
    options?: ContextSourceResolveOptions,
  ): Promise<ContextSourceSnapshot>;
}
