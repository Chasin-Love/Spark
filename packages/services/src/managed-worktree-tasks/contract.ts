import type { Event } from "@spark/rpc";
import type {
  ManagedWorktreeCreation,
  ManagedWorktreeCreationSettlement,
  ManagedWorktreeEntry,
  ManagedWorktreeError,
  ManagedWorktreeStartRefs,
  RemoveManagedWorktreeResult,
} from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import type { CommandEnvelope } from "@spark/shared/zcode-protocol-v4";
import { createServiceDescriptor } from "#src/descriptors.js";

export interface ManagedWorktreeGroup {
  sourceRoot: string;
  worktrees: ManagedWorktreeEntry[];
}

export interface ManagedWorktreeWorkspace {
  /** The workspace the task belongs to (the project's main directory). */
  workspacePath: string;
  workspaceIdentity?: string;
}

/** The result of a startup creation: on success the creation proceeds in the background, and progress is pushed through onDidChangeCreations. */
export type StartManagedWorktreeCreationResult =
  | { ok: true; creationId: string }
  | { ok: false; error: ManagedWorktreeError };

/**
 * The only manager of managed worktrees (docs/git/worktree.md section 5.1). Local desktop Host only.
 * worktree facts = git worktree list + the managed layout; task ownership = tasks-index worktree_root;
 * a creation in progress = the creation record in this service's memory.
 */
export interface IManagedWorktreeService {
  /**
   * New task: create a worktree in the repository where the project's main directory is, then create a session under the project workspace and send the first message.
   * The envelope must be a createSession with firstInput; when ref is null, check out from the main directory's current HEAD.
   */
  startNewTask(
    params: ManagedWorktreeWorkspace & {
      projectId: string;
      ref: string | null;
      envelope: CommandEnvelope;
    },
  ): Promise<StartManagedWorktreeCreationResult>;
  /** Fork into a new worktree: the starting point is the HEAD of the parent task's cwd; the envelope must be forkAssistant. */
  forkToWorktree(
    params: ManagedWorktreeWorkspace & { envelope: CommandEnvelope },
  ): Promise<StartManagedWorktreeCreationResult>;
  /** Retry after failure: when the worktree is already built only redo the session creation, otherwise create the worktree again. */
  retryCreation(params: { creationId: string }): Promise<void>;
  /** After a failure, create the session in the project's main directory instead and send the first message (used only for new tasks). */
  continueWithoutWorktree(params: { creationId: string }): Promise<void>;
  /** Abandon after failure: delete the leftover worktree and record; the first message of a new task is handed back to the draft through settlement. */
  dismissCreation(params: { creationId: string }): Promise<void>;
  listCreations(): Promise<ManagedWorktreeCreation[]>;
  /** Push the full list when the set of creation records changes (the creation records are the only data source, and the renderer does not derive). */
  onDidChangeCreations: Event<ManagedWorktreeCreation[]>;
  /** A creation ends (the session has started or been abandoned). */
  onDidSettleCreation: Event<ManagedWorktreeCreationSettlement>;

  listWorktrees(params: { projectId: string }): Promise<{ groups: ManagedWorktreeGroup[] }>;
  /** Delete after the occupancy check passes; force is allowed only for a leftover worktree used by no task (section 3.11). */
  removeWorktree(params: {
    projectId: string;
    path: string;
    force?: boolean;
  }): Promise<RemoveManagedWorktreeResult>;
  /** Clean up registrations whose directory has been manually deleted. */
  pruneWorktrees(params: { projectId: string; sourceRoot: string }): Promise<void>;
  /** Candidates for the branch capsule in worktree mode (the repository where the project's main directory is), with no fetch executed. */
  listStartRefs(params: { projectId: string }): Promise<ManagedWorktreeStartRefs | null>;
  /**
   * Whether the task's worktree is still usable (the directory exists and is still a managed worktree). After deletion the task is read-only by the
   * 'workspace directory invalid' rule (section 3.12); the basis is the task's worktree, not the workspace.
   */
  isWorktreeAvailable(params: { worktreeRoot: string }): Promise<boolean>;
  /** Whether the workspace's CLI supports a session cwd different from the workspace; when unsupported, the UI disables the entry. */
  supportsWorktreeCwd(params: ManagedWorktreeWorkspace): Promise<boolean>;
}

export const IManagedWorktreeService = createServiceDescriptor<IManagedWorktreeService>(
  ServiceChannels.ManagedWorktrees,
);
