import { basename, resolve } from "node:path";
import {
  createWorkspaceHookBundleSnapshot,
  type WorkspaceHookBundleSnapshot,
} from "@spark/contracts";
import { digestSummary, workspaceIdentitySummary } from "@spark/core";
import {
  buildWorkspaceHookBundleSnapshot,
  readWorkspaceHookProjectSources,
  readWorkspaceHookScriptStates,
  type WorkspaceHookRuntimeRoot,
} from "@spark/shared/workspace-hook-discovery";
import {
  WorkspaceHookMutationError,
  writeWorkspaceHookConfiguredToggle,
} from "@spark/shared/workspace-hook-mutation";
import type { WorkspaceHookReviewMutationPort } from "./workspace-hook-review-controller.js";

export interface WorkspaceHookReviewMutationPortOptions {
  workingDirectory: string;
  workspaceIdentity: string;
  projectConfigPath?: string;
  runtimeRoot: WorkspaceHookRuntimeRoot;
}

const workspaceMutationTails = new Map<string, Promise<void>>();

export function createWorkspaceHookReviewMutationPort(
  options: WorkspaceHookReviewMutationPortOptions,
): WorkspaceHookReviewMutationPort {
  const workingDirectory = resolve(options.workingDirectory);
  const editableConfigPath = resolve(workingDirectory, ".spark", "config.json");
  const lockKey = editableConfigPath;

  return {
    toggle(input, onWriteCommitted) {
      return withWorkspaceMutationLock(lockKey, async () => {
        const current = await rebuildSnapshot(options);
        // These three failures must be told apart: sharing workspace_hooks_snapshot_mismatch
        // would leave the user unable to tell "workspace changed", "config really changed" and "config unreadable" apart.
        if (current.workspaceIdentity !== input.snapshot.workspaceIdentity) {
          throw new WorkspaceHookMutationError(
            "workspace_hooks_snapshot_mismatch",
            // The message reaches telemetry.errorMessage via the controller, so redact right here:
            // the identity itself is an absolute path, and reporting a full workspace path is forbidden.
            `Workspace Hook identity changed after review (expected ${workspaceIdentitySummary(
              input.snapshot.workspaceIdentity,
            )}, got ${workspaceIdentitySummary(current.workspaceIdentity)})`,
          );
        }
        if (current.bundleDigest !== input.snapshot.bundleDigest) {
          throw new WorkspaceHookMutationError(
            "workspace_hooks_bundle_changed",
            `Workspace Hook bundle changed after review (expected ${digestSummary(
              input.snapshot.bundleDigest,
            )}, got ${digestSummary(current.bundleDigest)})`,
          );
        }

        await writeWorkspaceHookConfiguredToggle({
          configPath: editableConfigPath,
          snapshot: current,
          reviewItemId: input.reviewItemId,
          enabled: input.enabled,
        });
        await onWriteCommitted();
        return rebuildSnapshot(options);
      });
    },
  };
}

async function rebuildSnapshot(
  options: WorkspaceHookReviewMutationPortOptions,
): Promise<WorkspaceHookBundleSnapshot> {
  const discovery = await readWorkspaceHookProjectSources({
    workingDirectory: options.workingDirectory,
    ...(options.projectConfigPath ? { explicitProjectConfigPath: options.projectConfigPath } : {}),
  });
  if (discovery.errors.length > 0) {
    // Report only the filename, not the absolute path ("no source path recorded");
    // the full path and the original error stay in cause, walking the logger debug channel, never telemetry.
    const failed = discovery.errors[0]?.path;
    throw new WorkspaceHookMutationError(
      "workspace_hooks_config_unreadable",
      `Workspace Hook config could not be read: ${failed ? basename(failed) : "unknown"}`,
      { cause: discovery.errors[0]?.error },
    );
  }
  const snapshot = buildWorkspaceHookBundleSnapshot({
    workspaceIdentity: options.workspaceIdentity,
    workspacePath: options.workingDirectory,
    sources: discovery.sources,
    runtimeRoot: options.runtimeRoot,
    // The rebuilt snapshot replaces the Runtime current snapshot and must bind script content the same way as the Runtime entry (D24).
    scriptStates: await readWorkspaceHookScriptStates({
      workspacePath: options.workingDirectory,
      sources: discovery.sources,
    }),
  });
  if (!snapshot) {
    throw new WorkspaceHookMutationError(
      "workspace_hooks_snapshot_mismatch",
      "Workspace Hook bundle no longer exists",
    );
  }
  return createWorkspaceHookBundleSnapshot(snapshot);
}

async function withWorkspaceMutationLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = workspaceMutationTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolveGate) => {
    release = resolveGate;
  });
  const tail = previous.catch(() => undefined).then(() => gate);
  workspaceMutationTails.set(key, tail);

  await previous.catch(() => undefined);
  try {
    return await operation();
  } finally {
    release();
    if (workspaceMutationTails.get(key) === tail) workspaceMutationTails.delete(key);
  }
}
