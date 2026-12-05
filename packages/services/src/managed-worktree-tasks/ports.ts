// The injected ports of the managed worktree service (docs/git/worktree.md sections 5, 6): git, task rows, session commands, terminal queries and
// deletion leases are all injected through here, and assembled by node.ts.
import type { CommandAck, CommandEnvelope, CommandKey } from "@spark/shared/zcode-protocol-v4";
import type { GitWorktreeRepo } from "#src/git/managed-worktree/contract.js";
import type { WorktreeRemovalGate } from "#src/managed-worktree-tasks/removal-gate.js";
import type { ProjectRepositoryContract } from "#src/project-storage/contract.js";
import type { ManagedWorktreeWorkspace } from "./contract.js";

export interface ManagedWorktreeCommand extends ManagedWorktreeWorkspace {
  projectId?: string | null;
  envelope: CommandEnvelope;
}

export interface ManagedWorktreeServicePorts {
  /** Whether this Host is the local desktop Host; a remote Source Server is always rejected. */
  isLocalHost: boolean;
  repository(): Promise<ProjectRepositoryContract>;
  git: GitWorktreeRepo;
  /** The deletion lease and session operation gate; shares the same instance with the Agent service and terminal service (section 8.3). */
  removalGate: WorktreeRemovalGate;
  runtime: {
    hasTerminalsUnder(path: string): Promise<boolean>;
    /**
     * Ask the workspace's CLI to unload all resident sessions whose cwd is inside directory (session/releaseUnderDirectory).
     * Session selection and busy state are judged only by the CLI, and when any session is busy none is unloaded. Only an already existing CLI process is used.
     */
    releaseSessionsUnder(
      target: ManagedWorktreeWorkspace & { directory: string },
    ): Promise<{ released: string[]; busy: string[] }>;
  };
  agent: {
    supportsWorktreeCwd(target: ManagedWorktreeWorkspace): Promise<boolean>;
    /** Send a command with the Host's trusted identity (allowed to carry cwd / worktreeCreation / targetCwd). */
    sendCommand(command: ManagedWorktreeCommand): Promise<CommandAck>;
    /** Query the CLI's verdict on a command by commandId (commands/query); "unknown" when the CLI has no record. */
    queryCommandResult(
      target: ManagedWorktreeWorkspace & { key: CommandKey },
    ): Promise<CommandAck | "unknown">;
  };
  /** Reported when the number being created changes (blocks exit, section 6.4). */
  reportCreatingCount?(count: number): void;
  afterChange?(): Promise<void>;
  now?(): number;
}
