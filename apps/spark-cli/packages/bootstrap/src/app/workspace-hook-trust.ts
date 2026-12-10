import {
  createDefaultFileWorkspaceHookTrustStore,
} from "@spark/adapters/storage";
import { resolveWorkspaceHookTrustIdentityForWorkspace } from "@spark/adapters/config";
import { isRemoteWorkspaceIdentity } from "@spark/shared";
import { readWorkspaceHookScriptState } from "@spark/shared/workspace-hook-discovery";
import {
  InMemoryWorkspaceHookPolicyProvider,
  WorkspaceHookTrustCoordinator,
  createWorkspaceHookRuntimeAdmission,
  emitWorkspaceHookTelemetry,
  type WorkspaceHookAdmissionState,
  type WorkspaceHookReviewTarget,
  type WorkspaceHookRuntimeAdmissionPort,
  type WorkspaceHookPolicyProvider,
} from "@spark/core";
import { SessionEventType } from "@spark/contracts";
import type {
  Logger,
  SessionId,
  WorkspaceHookBundleSnapshot,
  WorkspaceHookPolicy,
  WorkspaceHookAdmissionUpdatedPayload,
} from "@spark/contracts";
import type {
  WorkspaceHookReviewDecision,
  WorkspaceHookReviewRequestPayload,
  WorkspaceHookTrustRevokeTarget,
} from "@spark/shared/forge-protocol-v4";
import type { WorkspaceHookRuntimeRoot } from "@spark/shared/workspace-hook-discovery";
import {
  WorkspaceHookReviewController,
  type WorkspaceHookReviewCommandResult,
  type WorkspaceHookReviewHostPort,
  type WorkspaceHookReviewLifecycleEvent,
} from "./workspace-hook-review-controller.js";
import { createWorkspaceHookReviewMutationPort } from "./workspace-hook-review-mutation.js";
import type { WorkspaceHookReviewHostContext } from "./types.js";

export interface WorkspaceHookRuntimeSecurity {
  admission: WorkspaceHookRuntimeAdmissionPort;
  snapshot: WorkspaceHookBundleSnapshot;
  /**
   * The Trust store is a file, while the coordinator
   * persistentRecords is a per-session in-memory mirror, loaded once at session creation.
   * Settings inline trust (the taskless pretrust path) writes the file and returns; the coordinator of a running session
   * neither updates its records nor bumps the revision - a trusted Hook keeps being refused, and the banner
   * pendingCount stays at the old value. After a pretrust grant succeeds, this method must be called to reload the file into this
   * sessions coordinator and re-emit admission state, aligned with the in-task respond path.
   */
  reloadTrust(): Promise<void>;
  /** Soft gate: open a review flow on demand; a safe no-op when nothing is pending. */
  requestReview(target: {
    workspaceIdentity: string;
    bundleDigest: string;
  }): Promise<WorkspaceHookReviewCommandResult>;
  respond(
    target: WorkspaceHookReviewTarget,
    decision: WorkspaceHookReviewDecision,
  ): Promise<WorkspaceHookReviewCommandResult>;
  toggle(
    target: WorkspaceHookReviewTarget,
    reviewItemId: string,
    enabled: boolean,
  ): Promise<
    WorkspaceHookReviewCommandResult & {
      request?: WorkspaceHookReviewRequestPayload;
    }
  >;
  revoke(
    target: WorkspaceHookReviewTarget,
    reviewItemIds: readonly string[],
  ): Promise<WorkspaceHookReviewCommandResult>;
  revokeCurrent(target: WorkspaceHookTrustRevokeTarget): Promise<WorkspaceHookReviewCommandResult>;
}

export function createWorkspaceHookRuntimeSecurity(input: {
  appVersion?: string;
  emitAdmissionEvent?: (event: {
    type: typeof SessionEventType.WorkspaceHookAdmissionUpdated;
    payload: WorkspaceHookAdmissionUpdatedPayload;
  }) => Promise<void>;
  emitReviewEvent?: (event: WorkspaceHookReviewLifecycleEvent) => Promise<void>;
  /** Resolves the managed-worktree data root (SPARK_DATA_BASE_DIR); defaults to process.env. */
  env?: Record<string, string | undefined>;
  /**
   * The session workspaceKey (local = workspacePath, remote = identity). AdmissionUpdated and the review request
   * emit only it outward; snapshot.workspaceIdentity is the Trust identity, used only for record/policy/revision (D23).
   * Default falls back to snapshot.workspaceIdentity.
   */
  workspaceKey?: string;
  logger: Logger;
  projectConfigPath?: string;
  policy?: WorkspaceHookPolicy;
  policyProvider?: WorkspaceHookPolicyProvider;
  reviewHost?: WorkspaceHookReviewHostContext;
  workspaceHookTrustEnabled?: boolean;
  runtimeRoot: WorkspaceHookRuntimeRoot;
  sessionId: SessionId;
  snapshot?: WorkspaceHookBundleSnapshot;
  userConfigPath: string;
  workingDirectory: string;
  /** Tests inject a temporary HOME; production passes nothing, and the Trust store lands in the real ~/.spark/security. */
  homeDir?: string;
}): WorkspaceHookRuntimeSecurity | undefined {
  if (!input.snapshot) return undefined;
  const externalWorkspaceIdentity = input.workspaceKey ?? input.snapshot.workspaceIdentity;
  const policyProvider =
    input.policyProvider ?? new InMemoryWorkspaceHookPolicyProvider(input.policy);
  const coordinator = new WorkspaceHookTrustCoordinator({
    coordinatorEpoch: crypto.randomUUID(),
    policyProvider,
  });
  // With Rollout off, the old hard block must hold and the existing Trust store must not be read; the Trust file is kept,
  // so the choices the user already made keep working once the switch is turned back on later.
  const trustEnabled = input.workspaceHookTrustEnabled === true;
  const store = trustEnabled
    ? createDefaultFileWorkspaceHookTrustStore({
        userConfigPath: input.userConfigPath,
        ...(input.homeDir ? { homeDir: input.homeDir } : {}),
      })
    : undefined;
  const ready = trustEnabled
    ? loadWorkspaceHookTrustStore({
        coordinator,
        logger: input.logger,
        store: store as NonNullable<typeof store>,
      })
    : Promise.resolve();
  let controller: WorkspaceHookReviewController | undefined;
  // Soft gate: onAdmissionStateChanged -> emits the WorkspaceHookAdmissionUpdated session event.
  // Fired after activate() finishes evaluating and after replaceSnapshot, for the projection layer to write the snapshot fields.
  const onAdmissionStateChanged:
    | ((state: WorkspaceHookAdmissionState) => void)
    | undefined = input.emitAdmissionEvent
    ? (state) => {
        void input.emitAdmissionEvent!({
          type: SessionEventType.WorkspaceHookAdmissionUpdated,
          payload: {
            pendingCount: state.pendingCount,
            bundleDigest: state.bundleDigest,
            // Fix reason (D23): state.workspaceIdentity comes from the snapshot and is the Trust identity; inside a managed worktree
            // it is the source repo path. The UI Banner compares by workspaceKey, and sending the Trust identity would hide the banner.
            workspaceIdentity: externalWorkspaceIdentity,
          },
        }).catch((error: unknown) => {
          input.logger.warn("Failed to emit WorkspaceHookAdmissionUpdated", {
            errorType: error instanceof Error ? error.name : typeof error,
            event: "workspace_hook.admission_event_emit_failed",
            module: "bootstrap.workspace_hook_trust",
          });
        });
      }
    : undefined;
  const admission = createWorkspaceHookRuntimeAdmission({
    coordinator,
    enabled: trustEnabled,
    logger: input.logger,
    ready,
    ...(onAdmissionStateChanged ? { onAdmissionStateChanged } : {}),
    readScriptState: readWorkspaceHookScriptState,
    snapshot: input.snapshot,
  });

  if (trustEnabled && input.reviewHost && input.emitReviewEvent) {
    const host: WorkspaceHookReviewHostPort = {
      ...input.reviewHost,
      emit: input.emitReviewEvent,
    };
    controller = new WorkspaceHookReviewController({
      admission,
      appVersion: input.appVersion,
      coordinator,
      host,
      logger: input.logger,
      mutation: createWorkspaceHookReviewMutationPort({
        workingDirectory: input.workingDirectory,
        workspaceIdentity: input.snapshot.workspaceIdentity,
        projectConfigPath: input.projectConfigPath,
        runtimeRoot: input.runtimeRoot,
      }),
      sessionId: input.sessionId,
      store: store as NonNullable<typeof store>,
      // The target workspaceIdentity is the workspaceKey: locally, the Trust identity is resolved from the path.
      // Fix reason (third-round CR-02): a remote Trust identity is built from host and execution directory; the whole workspaceKey
      // was once passed in as a path, yielding host:/remote:... and never equal to the snapshot, so review and revoke of remote sessions all failed.
      // A remote key must be this sessions workspaceKey, then resolved by this sessions execution directory; other keys return verbatim and are judged mismatch later.
      workspaceKey: externalWorkspaceIdentity,
      resolveTargetTrustIdentity: (workspaceKey) =>
        isRemoteWorkspaceIdentity(workspaceKey) && workspaceKey !== externalWorkspaceIdentity
          ? Promise.resolve(workspaceKey)
          : resolveWorkspaceHookTrustIdentityForWorkspace({
              ...(isRemoteWorkspaceIdentity(workspaceKey)
                ? { workspacePath: input.workingDirectory, workspaceIdentity: workspaceKey }
                : { workspacePath: workspaceKey }),
              ...(input.env ? { env: input.env } : {}),
            }),
    });
  }

  const unavailable = (): WorkspaceHookReviewCommandResult => ({
    accepted: false,
    reasonCode: trustEnabled
      ? "workspace_hooks_require_trust_capable_host"
      : "workspace_hooks_feature_disabled",
  });
  return {
    admission,
    snapshot: input.snapshot,
    reloadTrust: async () => {
      if (!trustEnabled || !store) return;
      await loadWorkspaceHookTrustStore({ coordinator, logger: input.logger, store });
      // replacePersistentTrustRecords has already bumped the revision and cleared the evaluation cache;
      // activate is idempotent (skips the ready wait): re-evaluate and re-emit admission state
      // (emitted even at pendingCount === 0, to clear the banner).
      await admission.activate("resume");
    },
    requestReview: (target) =>
      controller
        ? controller.requestReview(target)
        : Promise.resolve(unavailable()),
    respond: (target, decision) =>
      controller ? controller.respond(target, decision) : Promise.resolve(unavailable()),
    toggle: (target, reviewItemId, enabled) =>
      controller
        ? controller.toggle(target, reviewItemId, enabled)
        : Promise.resolve(unavailable()),
    revoke: (target, reviewItemIds) =>
      controller ? controller.revoke(target, reviewItemIds) : Promise.resolve(unavailable()),
    revokeCurrent: (target) =>
      controller ? controller.revokeCurrent(target) : Promise.resolve(unavailable()),
  };
}

async function loadWorkspaceHookTrustStore(input: {
  coordinator: WorkspaceHookTrustCoordinator;
  logger: Logger;
  store: ReturnType<typeof createDefaultFileWorkspaceHookTrustStore>;
}): Promise<void> {
  try {
    const loaded = await (await input.store).load();
    input.coordinator.replacePersistentTrustRecords(loaded.records, {
      status: loaded.status,
      ...(loaded.status === "corrupt" ? { recoveredCorruptPath: loaded.recoveredCorruptPath } : {}),
    });
  } catch (error) {
    input.coordinator.replacePersistentTrustRecords([], { status: "corrupt" });
    emitWorkspaceHookTelemetry(input.logger, "workspace_hook.trust_store_failure", {
      reasonCode: "workspace_hooks_trust_store_corrupt",
    });
    input.logger.warn("Workspace Hook Trust store bootstrap failed closed", {
      errorType: error instanceof Error ? error.name : typeof error,
      event: "workspace_hook.trust_store.bootstrap_failed",
      module: "bootstrap.workspace_hook_trust",
      reasonCode: "workspace_hooks_trust_store_corrupt",
      status: "completed",
    });
  }
}
