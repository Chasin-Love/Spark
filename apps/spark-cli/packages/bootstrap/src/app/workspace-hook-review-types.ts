import {
  SessionEventType,
  type WorkspaceHookBundleSnapshot,
  type WorkspaceHookReasonCode,
  type WorkspaceHookTrustRecord,
  type Logger,
  type WorkspaceHookAdmissionUpdatedPayload,
} from "@spark/contracts";
import type { WorkspaceHookRuntimeAdmissionPort, WorkspaceHookTrustCoordinator } from "@spark/core";
import type { WorkspaceHookReviewRequestPayload } from "@spark/shared/zcode-protocol-v4";

export type WorkspaceHookReviewLifecycleEvent =
  | {
      type: typeof SessionEventType.WorkspaceHookReviewRequested;
      payload: { request: WorkspaceHookReviewRequestPayload };
    }
  | {
      type: typeof SessionEventType.WorkspaceHookReviewSettled;
      payload: {
        interactionId: string;
        state: "resolved" | "timed_out" | "configuration_error";
        reasonCode?: string;
      };
    }
  | {
      type: typeof SessionEventType.WorkspaceHookReviewSuperseded;
      payload: { interactionId: string; supersededByInteractionId: string };
    }
  | {
      type: typeof SessionEventType.WorkspaceHookAdmissionUpdated;
      payload: WorkspaceHookAdmissionUpdatedPayload;
    };

export interface WorkspaceHookReviewHostPort {
  taskId: string;
  runId: string;
  workspaceLabel: string;
  remoteSessionId?: string;
  emit(event: WorkspaceHookReviewLifecycleEvent): Promise<void>;
}

export interface WorkspaceHookReviewMutationPort {
  toggle(
    input: {
      snapshot: WorkspaceHookBundleSnapshot;
      reviewItemId: string;
      enabled: boolean;
    },
    onWriteCommitted: () => void | Promise<void>,
  ): Promise<WorkspaceHookBundleSnapshot>;
}

export interface WorkspaceHookTrustStoreMutationPort {
  grant(
    records: readonly WorkspaceHookTrustRecord[],
  ): Promise<{ records: WorkspaceHookTrustRecord[] }>;
  revoke(input: {
    workspaceIdentity: string;
    hookDeclarationDigests?: readonly string[];
  }): Promise<{ records: WorkspaceHookTrustRecord[] }>;
}

export type WorkspaceHookReviewCommandResult =
  | { accepted: true; reviewItemIds: string[] }
  | { accepted: false; reasonCode: WorkspaceHookReasonCode };

export interface WorkspaceHookReviewControllerOptions {
  admission: WorkspaceHookRuntimeAdmissionPort;
  appVersion?: string;
  coordinator: WorkspaceHookTrustCoordinator;
  host: WorkspaceHookReviewHostPort;
  logger?: Logger;
  mutation: WorkspaceHookReviewMutationPort;
  sessionId: string;
  store: Promise<WorkspaceHookTrustStoreMutationPort>;
  now?: () => number;
  createId?: () => string;
  /**
   * Resolve the command target workspaceIdentity (UI side it is the workspaceKey: a local path or a remote identity) into
   * the Hook Trust identity (D23), then compare with the snapshot. Default returns it verbatim (equivalent outside managed worktrees).
   */
  resolveTargetTrustIdentity?: (workspaceIdentity: string) => Promise<string>;
  /**
   * The sessions own workspaceKey (local = workspacePath, remote = identity). Outward fields (review request,
   * AdmissionUpdated) emit only it; snapshot.workspaceIdentity is the Trust identity, internal use only (D23).
   * Default falls back to snapshot.workspaceIdentity (the two are identical outside managed worktrees).
   */
  workspaceKey?: string;
}
