import { copyFile, lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  GitCheckpointConflict,
  GitCheckpointDiff,
  GitCheckpointMeta,
  GitCheckpointRestoreResult,
} from "@spark/shared";
import { getGitCheckpointIndexRootDir } from "../../paths.js";
import { toWorkspaceRelativeGitPath } from "../config.js";
import {
  createGitCommandProvider,
  type GitCommandProvider,
} from "../providers/gitCommandProvider.js";
import { createGitCliRepo, type GitCliRepo } from "./gitCliRepo.js";
import {
  buildAffectedRepoPaths,
  buildCheckpointEnv,
  getCheckpointRefName,
  getWorkspacePathspec,
  mergeCheckpointDiff,
  normalizeAffectedRepoPath,
  parseLsTree,
  parseNameStatus,
  parseNumstat,
  removeFileIfExists,
  toAbsolutePath,
} from "./gitCheckpointHelpers.js";
import { ensureGitCommandSucceeded } from "./gitCliHelpers.js";

interface GitCheckpointRepo {
  createCheckpoint(params: {
    workspacePath: string;
    checkpointId: string;
  }): Promise<GitCheckpointMeta>;
  diffCheckpoints(params: {
    workspacePath: string;
    from: GitCheckpointMeta;
    to: GitCheckpointMeta;
  }): Promise<GitCheckpointDiff>;
  restoreBetweenCheckpoints(params: {
    workspacePath: string;
    from: GitCheckpointMeta;
    to: GitCheckpointMeta;
    force?: boolean;
  }): Promise<GitCheckpointRestoreResult>;
  deleteCheckpoint(params: { workspacePath: string; checkpoint: GitCheckpointMeta }): Promise<void>;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

export function createGitCheckpointRepo(options?: {
  commandProvider?: GitCommandProvider;
  gitRepo?: Pick<GitCliRepo, "resolveRepository">;
}): GitCheckpointRepo {
  const commandProvider = options?.commandProvider ?? createGitCommandProvider();
  const gitRepo = options?.gitRepo ?? createGitCliRepo({ commandProvider });

  async function ensureRepository(
    workspacePath: string,
  ): Promise<Awaited<ReturnType<typeof gitRepo.resolveRepository>>> {
    // All checkpoint operations must rest on the premise that "the current workspace corresponds to one real Git repository".
    // Repository resolution and capability precondition checks are done uniformly here, to avoid inconsistent error semantics after each method judges on its own.
    const resolution = await gitRepo.resolveRepository(workspacePath);
    if (!resolution.isGitAvailable) {
      throw new Error("Git binary is not available in the current environment.");
    }
    if (!resolution.isRepository) {
      throw new Error("Workspace is not inside a Git repository.");
    }
    return resolution;
  }

  async function computeCheckpointDiff(params: {
    workspacePath: string;
    from: GitCheckpointMeta;
    to: GitCheckpointMeta;
  }): Promise<GitCheckpointDiff> {
    // The diff between checkpoints is computed only for the current workspace scope, not the whole repository.
    // This way, when a monorepo subdirectory is opened, later restore / summary / conflict detection naturally converge within the current workspace boundary.
    const resolution = await ensureRepository(params.workspacePath);
    const pathspec = getWorkspacePathspec(resolution.workspaceInRepoPath);
    // The statistics range is narrowed inside the workspace pathspec; external diff and textconv are disabled uniformly by GitCommandProvider.
    const [nameStatusResult, numstatResult] = await Promise.all([
      commandProvider.run({
        cwd: resolution.repoRoot,
        args: [
          "diff",
          "--name-status",
          "--find-renames",
          "-z",
          params.from.commitOid,
          params.to.commitOid,
          "--",
          pathspec,
        ],
      }),
      commandProvider.run({
        cwd: resolution.repoRoot,
        args: [
          "diff",
          "--numstat",
          "--find-renames",
          "-z",
          params.from.commitOid,
          params.to.commitOid,
          "--",
          pathspec,
        ],
      }),
    ]);
    ensureGitCommandSucceeded("git diff --name-status checkpoint", nameStatusResult);
    ensureGitCommandSucceeded("git diff --numstat checkpoint", numstatResult);

    // name-status decides "which files changed and what kind of change", and numstat provides the added/removed statistics.
    // Put together, they give the structured checkpoint diff for the upper layer, not the raw Git text output.
    return mergeCheckpointDiff({
      repoRoot: resolution.repoRoot,
      workspaceInRepoPath: resolution.workspaceInRepoPath,
      fromCheckpointId: params.from.checkpointId,
      toCheckpointId: params.to.checkpointId,
      nameStatusEntries: parseNameStatus(nameStatusResult.stdout),
      numstat: parseNumstat(numstatResult.stdout),
    });
  }

  async function collectWorkspaceConflicts(params: {
    repoRoot: string;
    workspaceInRepoPath: string;
    from: GitCheckpointMeta;
    affectedRepoPaths: string[];
  }): Promise<GitCheckpointConflict[]> {
    if (params.affectedRepoPaths.length === 0) {
      return [];
    }

    // Conflict detection does not judge "whether the whole workspace is dirty", but whether, for the paths restore will touch,
    // the current disk state still equals the fromCheckpoint declared by the caller.
    // Only this way can the underlying capability still work safely when unrelated changes exist, without judging the whole repository unrecoverable across the board.
    const treeResult = await commandProvider.run({
      cwd: params.repoRoot,
      args: ["ls-tree", "-r", "-z", params.from.commitOid, "--", ...params.affectedRepoPaths],
    });
    ensureGitCommandSucceeded("git ls-tree checkpoint paths", treeResult);
    const treeEntries = parseLsTree(treeResult.stdout);

    const conflicts: GitCheckpointConflict[] = [];
    for (const repoRelativePath of params.affectedRepoPaths) {
      const absolutePath = toAbsolutePath(params.repoRoot, repoRelativePath);
      const expectedEntry = treeEntries.get(repoRelativePath);

      if (!expectedEntry) {
        // The path does not exist in fromCheckpoint, which means by baseline semantics it should not appear on disk at all.
        // If it exists now, it means the user or another flow added that file after the checkpoint, which is an overwrite risk.
        if (!(await pathExists(absolutePath))) {
          continue;
        }
        conflicts.push({
          path: absolutePath,
          repoRelativePath,
          workspaceRelativePath: toWorkspaceRelativeGitPath(
            repoRelativePath,
            params.workspaceInRepoPath,
          ),
          reason: "unexpected-file-in-worktree",
        });
        continue;
      }

      let stats: Awaited<ReturnType<typeof lstat>>;
      try {
        stats = await lstat(absolutePath);
      } catch {
        // fromCheckpoint requires that file to exist, but it is no longer on disk; if restore wrote it straight back,
        // it would overwrite the real user action of "why the file disappeared", so the conflict must be reported explicitly first.
        conflicts.push({
          path: absolutePath,
          repoRelativePath,
          workspaceRelativePath: toWorkspaceRelativeGitPath(
            repoRelativePath,
            params.workspaceInRepoPath,
          ),
          reason: "missing-in-worktree",
        });
        continue;
      }

      const expectsSymlink = expectedEntry.mode === "120000";
      if (stats.isDirectory() || (expectsSymlink && !stats.isSymbolicLink())) {
        // The current implementation handles only file states Git can express stably; if the checkpoint expects a file/symlink,
        // and the disk has now become a directory or another type, a direct restore easily causes semantic misalignment, so it is handled as a type conflict.
        conflicts.push({
          path: absolutePath,
          repoRelativePath,
          workspaceRelativePath: toWorkspaceRelativeGitPath(
            repoRelativePath,
            params.workspaceInRepoPath,
          ),
          reason: "type-mismatch",
        });
        continue;
      }

      const hashResult = await commandProvider.run({
        cwd: params.repoRoot,
        args: ["hash-object", "--no-filters", absolutePath],
      });
      ensureGitCommandSucceeded("git hash-object checkpoint verify", hashResult);
      if (hashResult.stdout.trim() === expectedEntry.objectId) {
        continue;
      }

      // Weak signals such as timestamps and sizes are not compared here; the blob hash is compared directly.
      // Only when the content is exactly identical is it regarded as "the current disk still stays at the fromCheckpoint baseline".
      conflicts.push({
        path: absolutePath,
        repoRelativePath,
        workspaceRelativePath: toWorkspaceRelativeGitPath(
          repoRelativePath,
          params.workspaceInRepoPath,
        ),
        reason: "content-mismatch",
      });
    }

    const deduped = new Map<string, GitCheckpointConflict>();
    for (const conflict of conflicts) {
      deduped.set(conflict.repoRelativePath, conflict);
    }
    return [...deduped.values()];
  }

  return {
    /**
     * Creates an immutable snapshot of workspace files.
     *
     * Overall flow:
     * 1. Resolve the Git repository and scope corresponding to the workspace
     * 2. Collect the current live worktree state with a temporary GIT_INDEX_FILE
     * 3. Generate an internal hidden commit through write-tree / commit-tree
     * 4. Hang this commit on a hidden ref, to prevent Git GC from clearing it early
     * 5. Return the metadata the manifest needs
     *
     * Key constraints:
     * - Do not pollute the user's real index
     * - Do not produce user-visible branches or ordinary commits
     * - The scope always follows the current workspace, rather than snapshotting the whole repo indiscriminately
     */
    async createCheckpoint(params) {
      const resolution = await ensureRepository(params.workspacePath);
      const refName = getCheckpointRefName(params.workspacePath, params.checkpointId);
      const tempIndexRootDir = getGitCheckpointIndexRootDir();
      await mkdir(tempIndexRootDir, { recursive: true });
      const tempIndexDir = await mkdtemp(resolve(tempIndexRootDir, "index-"));
      const tempIndexPath = resolve(tempIndexDir, "index");
      const env = buildCheckpointEnv(tempIndexPath);
      const pathspec = getWorkspacePathspec(resolution.workspaceInRepoPath);

      try {
        // Warm up the temporary index: prefer copying the user's real index, degrade to read-tree HEAD, and in the worst case fall back to an empty index.
        // Background: with an empty index, git add -A would open/read/hash all workspace files and write them to the object store,
        // and on Windows + Defender the per-file cost is magnified to 5-15ms, so a large repo easily breaks the 15s timeout.
        // After reusing the user index's stat cache, unchanged files take the stat-match fast path, skipping reads and object writes directly,
        // Mac/Linux benefit as well (add on a large repo drops from seconds to sub-second), and the final tree is decided by the worktree, so the semantics are fully equivalent.
        // Resolve the real index path with rev-parse --git-path index, compatible with worktree / submodule scenarios.
        const indexPathResult = await commandProvider.run({
          cwd: resolution.repoRoot,
          args: ["rev-parse", "--git-path", "index"],
        });
        let primed = false;
        if (indexPathResult.exitCode === 0) {
          const indexRelPath = indexPathResult.stdout.trim();
          if (indexRelPath.length > 0) {
            const userIndexPath = resolve(resolution.repoRoot, indexRelPath);
            try {
              await copyFile(userIndexPath, tempIndexPath);
              primed = true;
            } catch {
              // The user index does not exist (a freshly init'd empty repo) or there is no permission: degrade.
            }
          }
        }
        if (!primed) {
          // When there is no index to copy, fill the temporary index with the HEAD tree, at least letting tracked files take the hash-match path.
          // When HEAD does not exist (a brand-new repo), read-tree fails, and silently falling back to an empty index is allowed.
          const readTreeResult = await commandProvider.run({
            cwd: resolution.repoRoot,
            args: ["read-tree", "HEAD"],
            env,
          });
          if (readTreeResult.exitCode === 0) {
            primed = true;
          }
        }

        // Core implementation: solidify the current workspace's live state into a hidden commit with a temporary GIT_INDEX_FILE,
        // so it both reuses Git's object storage capability and does not pollute the user's real index / staged state.
        const addResult = await commandProvider.run({
          cwd: resolution.repoRoot,
          args: ["add", "-A", "--", pathspec],
          env,
        });
        ensureGitCommandSucceeded("git add checkpoint", addResult);

        // The temporary index has collected the complete state of the current workspace scope, and the next step freezes it into a tree object.
        const treeResult = await commandProvider.run({
          cwd: resolution.repoRoot,
          args: ["write-tree"],
          env,
        });
        ensureGitCommandSucceeded("git write-tree checkpoint", treeResult);

        // A checkpoint need not enter the user's branch history, but the Git object must have a stable anchor.
        // So an internal commit is created here, and then pointed at by a hidden ref afterwards.
        const commitResult = await commandProvider.run({
          cwd: resolution.repoRoot,
          args: [
            "commit-tree",
            treeResult.stdout.trim(),
            "-m",
            `forge checkpoint ${params.checkpointId}`,
          ],
          env,
        });
        ensureGitCommandSucceeded("git commit-tree checkpoint", commitResult);
        const commitOid = commitResult.stdout.trim();

        // A hidden ref is the checkpoint's "long-term reference", and it guarantees:
        // 1. Git will not treat this object as garbage and collect it directly
        // 2. Later diff / restore / delete can all stably find the corresponding commit by refName
        const updateRefResult = await commandProvider.run({
          cwd: resolution.repoRoot,
          args: ["update-ref", refName, commitOid],
        });
        ensureGitCommandSucceeded("git update-ref checkpoint", updateRefResult);

        return {
          checkpointId: params.checkpointId,
          workspacePath: params.workspacePath,
          repoRoot: resolution.repoRoot,
          workspaceInRepoPath: resolution.workspaceInRepoPath,
          createdAt: Date.now(),
          refName,
          commitOid,
          scope: "workspace",
        };
      } finally {
        // The temporary index serves only this checkpoint build, and must be cleaned up afterwards, to avoid leaking into the host environment.
        await rm(tempIndexDir, { recursive: true, force: true });
      }
    },

    /**
     * Compares the file differences of two checkpoints under the current workspace scope.
     *
     * This method itself is unaware of Spark Agent/task/turn, and answers only a pure file question:
     * "From fromCheckpoint to toCheckpoint, which files within this workspace range changed and how?"
     *
     * The return value is reused by restore, later summary capabilities, even potential debugging tools, so it stays pure-read and side-effect-free here.
     */
    async diffCheckpoints(params) {
      return await computeCheckpointDiff(params);
    },

    /**
     * Safely restores the current live workspace from fromCheckpoint to toCheckpoint.
     *
     * This is the most central method of the whole base, and its semantics is not "restore directly to some checkpoint",
     * but a "three-way comparison":
     * - The caller declares: the current disk should still be at fromCheckpoint
     * - The actual target: wanting to restore the file state to toCheckpoint
     * - The current reality: the disk may already have been changed further by the user or another flow
     *
     * So the execution order is:
     * 1. First compute the affected paths of from -> to
     * 2. Then check whether these paths currently still equal fromCheckpoint
     * 3. On a conflict return, without overwriting directly
     * 4. With no conflict or force=true, write the content of toCheckpoint back into the worktree
     * 5. Finally verify again, ensuring the real disk after restore already equals toCheckpoint
     */
    async restoreBetweenCheckpoints(params) {
      const resolution = await ensureRepository(params.workspacePath);
      const diff = await computeCheckpointDiff({
        workspacePath: params.workspacePath,
        from: params.from,
        to: params.to,
      });
      // The diff may contain both the current path and the old pre-rename path.
      // Here they are uniformly folded into the final affected path set, and the later conflict detection and deletion logic all work by this set.
      const affectedRepoPaths = buildAffectedRepoPaths(diff.files).map((path) =>
        normalizeAffectedRepoPath(resolution.repoRoot, path),
      );

      if (affectedRepoPaths.length === 0) {
        return {
          success: true,
          restoredPaths: [],
        };
      }

      const conflicts = await collectWorkspaceConflicts({
        repoRoot: resolution.repoRoot,
        workspaceInRepoPath: resolution.workspaceInRepoPath,
        from: params.from,
        affectedRepoPaths,
      });
      if (conflicts.length > 0 && params.force !== true) {
        // In default mode, once a related path is found to have deviated from fromCheckpoint, writing is refused.
        // This way the upper layer can throw the conflict info to the user, instead of the lower layer quietly overwriting their new changes.
        return {
          success: false,
          conflicts,
        };
      }

      const restoreRepoPaths = diff.files
        .filter((file) => file.kind !== "deleted")
        .map((file) => file.repoRelativePath);
      if (restoreRepoPaths.length > 0) {
        // The restore stage changes only the worktree, not the real index. Only then is rollback "file state restoration",
        // and not a destructive operation that secretly alters the user's staging area.
        const restoreResult = await commandProvider.run({
          cwd: resolution.repoRoot,
          args: [
            "restore",
            `--source=${params.to.commitOid}`,
            "--worktree",
            "--",
            ...restoreRepoPaths,
          ],
        });
        ensureGitCommandSucceeded("git restore checkpoint", restoreResult);
      }

      const deleteAbsolutePaths = new Set<string>();
      for (const file of diff.files) {
        if (file.kind === "deleted") {
          // toCheckpoint no longer contains these paths, so after restore the leftover entities in the live worktree must be deleted.
          deleteAbsolutePaths.add(file.path);
          continue;
        }
        if (file.kind === "renamed" && file.originalPath) {
          // In a rename scenario, git restore only restores the new path's content;
          // the old path must be deleted explicitly by us, to avoid "old and new files coexisting".
          deleteAbsolutePaths.add(file.originalPath);
        }
      }
      for (const path of deleteAbsolutePaths) {
        await removeFileIfExists(path);
      }

      const verifyConflicts = await collectWorkspaceConflicts({
        repoRoot: resolution.repoRoot,
        workspaceInRepoPath: resolution.workspaceInRepoPath,
        from: params.to,
        affectedRepoPaths,
      });
      if (verifyConflicts.length > 0) {
        // In theory there should be no deviation here; if there still is, the restore process did not truly bring the disk to the target state,
        // and continuing to return success would only solidify the wrong state, so it throws directly to let the caller notice the anomaly.
        throw new Error("Checkpoint restore verification failed.");
      }

      return {
        success: true,
        restoredPaths: diff.files.map((file) => file.path),
      };
    },

    /**
     * Deletes the Git ref of a checkpoint.
     *
     * Only the hidden ref is deleted here; deletion of the manifest is done by the upper store/service.
     * This way the repo layer focuses on Git object reference management and the store layer on local metadata file management, with clearer responsibilities.
     */
    async deleteCheckpoint(params) {
      const resolution = await ensureRepository(params.workspacePath);
      const deleteRefResult = await commandProvider.run({
        cwd: resolution.repoRoot,
        args: ["update-ref", "-d", params.checkpoint.refName],
      });
      ensureGitCommandSucceeded("git update-ref -d checkpoint", deleteRefResult, [0, 1]);
    },
  };
}

export type { GitCheckpointRepo };
