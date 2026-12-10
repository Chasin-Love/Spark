import {
  SessionEventType,
  isWorkspaceHookScriptUnavailable,
  type WorkspaceHookBundleSnapshot,
  type WorkspaceHookReasonCode,
} from "@spark/contracts";
import {
  WorkspaceHookReviewFlowRegistry,
  createWorkspaceHookTrustRecords,
  type WorkspaceHookReviewFlow,
  type WorkspaceHookReviewTarget,
  type WorkspaceHookRuntimeAdmissionPort,
  type WorkspaceHookSnapshotEvaluation,
  type WorkspaceHookTrustCoordinator,
} from "@spark/core";
import type {
  WorkspaceHookReviewDecision,
  WorkspaceHookReviewRequestPayload,
  WorkspaceHookTrustRevokeTarget,
} from "@spark/shared/forge-protocol-v4";
import { WorkspaceHookMutationError } from "@spark/shared/workspace-hook-mutation";

export type * from "./workspace-hook-review-types.js";
import type {
  WorkspaceHookReviewCommandResult,
  WorkspaceHookReviewControllerOptions,
  WorkspaceHookReviewHostPort,
  WorkspaceHookReviewMutationPort,
  WorkspaceHookTrustStoreMutationPort,
} from "./workspace-hook-review-types.js";
import {
  buildWorkspaceHookReviewRequest,
  resolveWorkspaceHookReviewDigests,
  toWorkspaceHookReviewTarget,
} from "./workspace-hook-review-request.js";
import { WorkspaceHookReviewTelemetry } from "./workspace-hook-review-telemetry.js";
import { superviseWorkspaceHookReviewFlow } from "./workspace-hook-review-supervisor.js";
import { applyWorkspaceHookRevoke } from "./workspace-hook-review-revoke.js";

export class WorkspaceHookReviewController {
  private readonly admission: WorkspaceHookRuntimeAdmissionPort;
  private readonly appVersion?: string;
  private readonly coordinator: WorkspaceHookTrustCoordinator;
  private readonly host: WorkspaceHookReviewHostPort;
  private readonly telemetry: WorkspaceHookReviewTelemetry;
  private readonly mutation: WorkspaceHookReviewMutationPort;
  private readonly sessionId: string;
  private readonly store: Promise<WorkspaceHookTrustStoreMutationPort>;
  private readonly now: () => number;
  private readonly createId: () => string;
  private readonly resolveTargetTrustIdentity: (workspaceIdentity: string) => Promise<string>;
  private readonly workspaceKey?: string;
  private readonly registry = new WorkspaceHookReviewFlowRegistry();
  /** flow -> the supervision promise. A WeakMap removes it automatically once the flow is collected, holding no extra reference. */
  private readonly supervisedFlows = new WeakMap<
    WorkspaceHookReviewFlow,
    Promise<void>
  >();
  private reviewFlowId?: string;
  private generation = 0;
  private mutationQueue: Promise<unknown> = Promise.resolve();

  constructor(options: WorkspaceHookReviewControllerOptions) {
    this.admission = options.admission;
    this.appVersion = options.appVersion;
    this.coordinator = options.coordinator;
    this.host = options.host;
    this.telemetry = new WorkspaceHookReviewTelemetry(
      this.admission,
      options.logger,
    );
    this.mutation = options.mutation;
    this.sessionId = options.sessionId;
    this.store = options.store;
    this.now = options.now ?? Date.now;
    this.createId = options.createId ?? (() => crypto.randomUUID());
    // Fix reason (D23): snapshot.workspaceIdentity is the Trust identity, normalized to the source repo
    // path inside a managed worktree; while the target sent by Settings/Banner carries the workspaceKey (the worktree path), and comparing directly would judge
    // every requestReview/revoke in a worktree as snapshot_mismatch. target is resolved through the same resolver first.
    // Call sites all await before reading the snapshot, leaving no replacement window between the read and the comparison.
    this.resolveTargetTrustIdentity =
      options.resolveTargetTrustIdentity ?? ((workspaceIdentity) => Promise.resolve(workspaceIdentity));
    this.workspaceKey = options.workspaceKey;
  }

  /** The workspace identity used by outward fields: the session workspaceKey, not the Trust identity (D23). */
  private externalWorkspaceIdentity(snapshot: WorkspaceHookBundleSnapshot): string {
    return this.workspaceKey ?? snapshot.workspaceIdentity;
  }

  /**
   * See workspace-hook-review-supervisor: every newly opened flow must be supervised by it.
   *
   * openOrReuseFlow reuses a still-pending identical flow
   * object, so repeated requestReview and revoke-reopen paths could each hang a supervisor on the same flow,
   * emitting ReviewSettled twice at timeout. Duplicate supervision is the same disease as missing supervision:
   * singleton by flow object - a repeated request reuses the existing supervision promise.
   */
  private superviseFlow(flow: WorkspaceHookReviewFlow): Promise<void> {
    const existing = this.supervisedFlows.get(flow);
    if (existing) return existing;
    const supervision = superviseWorkspaceHookReviewFlow({
      flow,
      host: this.host,
      registry: this.registry,
      sessionId: this.sessionId,
      telemetry: this.telemetry,
    });
    this.supervisedFlows.set(flow, supervision);
    return supervision;
  }

  /**
   * Soft gate: open a review flow on demand.
   *
   * Called via the requestWorkspaceHookReview command when the user clicks "Go review".
   * A safe no-op (returns accepted) when nothing is pending.
   * Idempotent reuse when a flow is already active (openOrReuseFlow).
   * Must be supervised through superviseFlow - otherwise the flow dies silently at timeout and the panel breaks permanently.
   */
  async requestReview(target: {
    workspaceIdentity: string;
    bundleDigest: string;
  }): Promise<WorkspaceHookReviewCommandResult> {
    const targetIdentity = await this.resolveTargetTrustIdentity(target.workspaceIdentity);
    const snapshot = this.admission.getCurrentSnapshot();
    if (
      targetIdentity !== snapshot.workspaceIdentity ||
      target.bundleDigest !== snapshot.bundleDigest
    ) {
      return {
        accepted: false,
        reasonCode: "workspace_hooks_snapshot_mismatch" as const,
      };
    }
    const evaluation = this.coordinator.evaluateSnapshot({ snapshot });
    // The old implementation treated only configuredEnabled=true pendings as reviewable, which deadlocked
    // once Settings locked the untrusted toggle - a disabled Hook never runs, never triggers the Banner,
    // and can never pre-establish Trust. The config gate and Trust are orthogonal; a review request already carries the full
    // snapshot items, so judging by admissionClass suffices, and a disabled item still does not run after being trusted.
    const hasPending = evaluation.items.some(
      (item) => item.admissionClass === "pending",
    );
    if (!hasPending) {
      if (evaluation.items.some((item) => item.trustState === "blocked_policy")) {
        return {
          accepted: false,
          reasonCode: "workspace_hooks_blocked_by_policy" as const,
        };
      }
      if (evaluation.storeStatus === "corrupt") {
        return {
          accepted: false,
          reasonCode: "workspace_hooks_trust_store_corrupt" as const,
        };
      }
      // No pending items: safe no-op
      return { accepted: true, reviewItemIds: [] };
    }
    const flow = await this.openOrReuseFlow(snapshot, evaluation);
    void this.superviseFlow(flow).catch(() => undefined);
    return { accepted: true, reviewItemIds: [] };
  }

  respond(
    target: WorkspaceHookReviewTarget,
    decision: WorkspaceHookReviewDecision,
  ): Promise<WorkspaceHookReviewCommandResult> {
    return this.enqueueMutation(async () => {
      const validation = this.registry.validate(target, decision);
      if (!validation.accepted) {
        this.telemetry.responseRejected(target, validation.reasonCode);
        return validation;
      }
      const flow = this.registry.getCurrentFlow(this.sessionId);
      if (!flow) {
        return {
          accepted: false,
          reasonCode: "workspace_hooks_review_superseded" as const,
        };
      }
      const targetIdentity = await this.resolveTargetTrustIdentity(target.workspaceIdentity);
      const snapshot = this.admission.getCurrentSnapshot();
      // The request binds the immutable snapshot bundle at open time. Today
      // replaceSnapshot has exactly one legal caller (toggle, superseding the old
      // flow through refreshPendingFlow), and equivalence validation rests on this implicit invariant; the day a config hot-watch
      // watcher becomes a second caller bypassing refreshPendingFlow, a missing tombstone would let authorization land on the new bundle.
      // Align with revokeCurrent by validating explicitly, removing the implicit dependency.
      if (
        targetIdentity !== snapshot.workspaceIdentity ||
        target.bundleDigest !== snapshot.bundleDigest
      ) {
        this.telemetry.responseRejected(
          target,
          "workspace_hooks_snapshot_mismatch",
        );
        return {
          accepted: false,
          reasonCode: "workspace_hooks_snapshot_mismatch" as const,
        };
      }
      // Explicitly check persistent-Trust policy eligibility before granting: a policy refusal thrown by
      // assertPersistentTrustMutationAllowed inside applyDecision, landing in the catch-all below,
      // would be uniformly reported as trust_store_corrupt ("trust store corrupt"), and under a tightened enterprise policy
      // the user would see a wrong diagnosis; aligned with the revoke path: a pre-check + a precise reasonCode.
      if (
        !this.coordinator.canMutatePersistentTrust(snapshot.workspaceIdentity)
      ) {
        this.telemetry.responseRejected(
          target,
          "workspace_hooks_blocked_by_policy",
        );
        return {
          accepted: false,
          reasonCode: "workspace_hooks_blocked_by_policy" as const,
        };
      }
      // When the entry script does not exist or cannot be read there is nothing to review (D24): selecting any such entry rejects wholesale.
      if (
        snapshot.hooks.some(
          (entry) =>
            validation.reviewItemIds.includes(entry.reviewItemId) &&
            isWorkspaceHookScriptUnavailable(entry),
        )
      ) {
        this.telemetry.responseRejected(target, "workspace_hook_script_unavailable");
        return {
          accepted: false,
          reasonCode: "workspace_hook_script_unavailable" as const,
        };
      }
      let applied: { grantedRecordCount?: number };
      try {
        applied = await this.applyPersistentTrust(validation.reviewItemIds);
      } catch (error) {
        // applyDecision can throw for non-store reasons - resolveWorkspaceHookReviewDigests
        // on an unknown reviewItemId, a coordinator internal error, a store write failure, etc. A bare catch would report every
        // failure as trust_store_corrupt and drop the original error entirely, the same class as the toggle path.
        // reasonCode unchanged (adding one needs a contracts review); only
        // errorMessage is passed through into telemetry for backtracking.
        //
        // Redaction: the WorkspaceHookMutationError message is already redacted upstream
        // (see workspace-hook-review-mutation.ts using workspaceIdentitySummary / digestSummary).
        // For any other Error only error.message is taken - upstream throw sites must guarantee the message carries no absolute path / full digest
        // (reporting a full workspace path / source path is forbidden).
        this.telemetry.trustStoreFailure(
          target.bundleDigest,
          error instanceof Error ? error.message : String(error),
        );
        return {
          accepted: false,
          reasonCode: "workspace_hooks_trust_store_corrupt" as const,
        };
      }
      this.telemetry.decisionAccepted(target, decision, {
        ...(applied.grantedRecordCount === undefined
          ? {}
          : { grantedRecordCount: applied.grantedRecordCount }),
        requestEnabledCount: flow.request.items.filter(
          (item) => item.configuredEnabled,
        ).length,
      });
      const resolved = this.registry.resolve(target, decision);
      // applyDecision and registry.resolve are not atomic - if the
      // registry deadline timer fires exactly in between, the flow turns timed_out, resolve returns
      // superseded, and "Trust persisted" gets reported as "review expired". The user retries on it, the troubleshooter
      // believes the write failed - the same class of misattribution.
      //
      // The decision already took effect (persistent Trust landed), so report accepted and emit
      // Settled as usual, letting the frontend converge to the settled state; a refused resolve only means the flow was already taken by another terminal state,
      // not that authorization failed. Here more is not wrong: the unauthorized is never called authorized.
      if (!resolved.accepted) {
        // Keep the observation: the flow was taken by another terminal state (usually the deadline firing exactly then).
        this.telemetry.responseRejected(target, resolved.reasonCode);
      }
      await this.host.emit({
        type: SessionEventType.WorkspaceHookReviewSettled,
        payload: { interactionId: target.interactionId, state: "resolved" },
      });
      // Soft gate: re-evaluate pending state after settle, notifying the projection layer to update the banner
      await this.emitAdmissionUpdatedAfterMutation();
      // Per-row inline Trust must not strip the other pending items of their operation entry. After the old generation settles,
      // if pending declarations remain, publish the next immutable generation at once; trusted rows disappear on the Settings
      // refresh, and the other rows stay operable.
      await this.refreshPendingFlow(snapshot);
      return resolved.accepted
        ? resolved
        : {
            accepted: true as const,
            reviewItemIds: [...validation.reviewItemIds],
          };
    });
  }

  toggle(
    target: WorkspaceHookReviewTarget,
    reviewItemId: string,
    enabled: boolean,
  ): Promise<
    WorkspaceHookReviewCommandResult & {
      request?: WorkspaceHookReviewRequestPayload;
    }
  > {
    return this.enqueueMutation(async () => {
      const validation = this.registry.validate(target, {
        action: "trust_selected",
        reviewItemIds: [reviewItemId],
      });
      if (!validation.accepted) return validation;
      const currentSnapshot = this.admission.getCurrentSnapshot();
      const entry = currentSnapshot.hooks.find(
        (item) => item.reviewItemId === reviewItemId,
      );
      if (!entry?.editable) {
        return {
          accepted: false,
          reasonCode: "workspace_hooks_snapshot_mismatch" as const,
        };
      }
      let writeCommitted = false;
      let nextSnapshot: WorkspaceHookBundleSnapshot;
      try {
        nextSnapshot = await this.mutation.toggle(
          { snapshot: currentSnapshot, reviewItemId, enabled },
          () => {
            writeCommitted = true;
            this.admission.invalidate("workspace_hooks_config_rebuild_failed");
          },
        );
        this.admission.replaceSnapshot(nextSnapshot);
      } catch (error) {
        if (!writeCommitted) {
          // A bare catch once reported every mutation-port failure uniformly as
          // config_write_failed - including a snapshot mismatch happening before any write (the bundle changed after review
          // / discovery read failed). The user retrying the "write" on it fails forever, and the real cause is masked.
          // Pass through by WorkspaceHookMutationError.code; telemetry carries cause for locating.
          const isMutationError =
            error instanceof WorkspaceHookMutationError ||
            (error instanceof Error &&
              error.name === "WorkspaceHookMutationError");
          const mutationCode = isMutationError
            ? ((error as WorkspaceHookMutationError)
                .code as WorkspaceHookReasonCode)
            : ("workspace_hooks_config_write_failed" as const);
          this.telemetry.toggleFailure(
            target.bundleDigest,
            mutationCode,
            error instanceof Error ? error.message : String(error),
          );
          return {
            accepted: false,
            reasonCode: mutationCode as WorkspaceHookReasonCode,
          };
        }
        this.telemetry.toggleFailure(
          target.bundleDigest,
          "workspace_hooks_config_rebuild_failed",
        );
        this.registry.fail(target, "workspace_hooks_config_rebuild_failed");
        await this.host.emit({
          type: SessionEventType.WorkspaceHookReviewSettled,
          payload: {
            interactionId: target.interactionId,
            state: "configuration_error",
            reasonCode: "workspace_hooks_config_rebuild_failed",
          },
        });
        return {
          accepted: false,
          reasonCode: "workspace_hooks_config_rebuild_failed" as const,
        };
      }

      const nextFlow = await this.refreshPendingFlow(nextSnapshot);
      // Soft gate: re-evaluate pending state after toggle rebuilds the bundle
      await this.emitAdmissionUpdatedAfterMutation();
      return {
        accepted: true,
        reviewItemIds: [reviewItemId],
        ...(nextFlow ? { request: nextFlow.request } : {}),
      };
    });
  }

  revoke(
    target: WorkspaceHookReviewTarget,
    reviewItemIds: readonly string[],
  ): Promise<WorkspaceHookReviewCommandResult> {
    return this.enqueueMutation(async () => {
      const validation = this.registry.validate(target, {
        action: "trust_selected",
        reviewItemIds: [...reviewItemIds],
      });
      if (!validation.accepted) return validation;
      const snapshot = this.admission.getCurrentSnapshot();
      const result = await applyWorkspaceHookRevoke({
        coordinator: this.coordinator,
        digests: resolveWorkspaceHookReviewDigests(
          snapshot,
          validation.reviewItemIds,
        ),
        reviewItemIds: validation.reviewItemIds,
        snapshot,
        store: this.store,
      });
      if (result.accepted) {
        this.telemetry.revoked(
          snapshot.bundleDigest,
          validation.reviewItemIds.length,
        );
        await this.refreshPendingFlow(snapshot);
        // Soft gate: re-evaluate pending state after revoke
        await this.emitAdmissionUpdatedAfterMutation();
      }
      return result;
    });
  }

  revokeCurrent(
    target: WorkspaceHookTrustRevokeTarget,
  ): Promise<WorkspaceHookReviewCommandResult> {
    return this.enqueueMutation(async () => {
      const targetIdentity = await this.resolveTargetTrustIdentity(target.workspaceIdentity);
      const snapshot = this.admission.getCurrentSnapshot();
      if (
        target.sessionId !== this.sessionId ||
        target.remoteSessionId !== this.host.remoteSessionId ||
        targetIdentity !== snapshot.workspaceIdentity ||
        target.bundleDigest !== snapshot.bundleDigest
      ) {
        return {
          accepted: false,
          reasonCode: "workspace_hooks_snapshot_mismatch" as const,
        };
      }
      const digests = [...new Set(target.hookDeclarationDigests)];
      const entries = snapshot.hooks.filter((entry) =>
        digests.includes(entry.hookDeclarationDigest),
      );
      if (
        digests.length === 0 ||
        new Set(entries.map((entry) => entry.hookDeclarationDigest)).size !==
          digests.length
      ) {
        return {
          accepted: false,
          reasonCode: "workspace_hooks_snapshot_mismatch" as const,
        };
      }
      const result = await applyWorkspaceHookRevoke({
        coordinator: this.coordinator,
        digests,
        reviewItemIds: entries.map((entry) => entry.reviewItemId),
        snapshot,
        store: this.store,
      });
      if (result.accepted) {
        this.telemetry.revoked(snapshot.bundleDigest, digests.length);
        await this.refreshPendingFlow(snapshot);
        // Soft gate: re-evaluate pending state after revokeCurrent
        await this.emitAdmissionUpdatedAfterMutation();
      }
      return result;
    });
  }

  private async refreshPendingFlow(
    snapshot: WorkspaceHookBundleSnapshot,
  ): Promise<WorkspaceHookReviewFlow | undefined> {
    const current = this.registry.getCurrentFlow(this.sessionId);
    if (!current || current.state.state !== "pending") {
      // Returning directly when no pending flow exists would leave
      // "grant -> review resolved -> revoke" with no re-authorization entry left in the current session,
      // forcing the user to start a new conversation.
      //
      // The semantics of revoke is revoked -> admission=pending, which should be re-asked anyway,
      // so a new flow is opened here when pending items truly resulted: no "grant trust directly" bypass is added,
      // and granting still happens only through the inline buttons bound by the current immutable review.
      return await this.openReviewFlowForNewPendingItems(snapshot);
    }
    const target = toWorkspaceHookReviewTarget(current.request);
    const evaluation = this.coordinator.evaluateSnapshot({ snapshot });
    const replacement = this.buildRequest(snapshot, evaluation, {
      reviewFlowId: current.request.reviewFlowId,
      generation: current.request.generation + 1,
    });
    const nextFlow = this.registry.supersede(target, replacement);
    this.telemetry.superseded(replacement);
    this.generation = replacement.generation;
    await this.host.emit({
      type: SessionEventType.WorkspaceHookReviewSuperseded,
      payload: {
        interactionId: current.request.interactionId,
        supersededByInteractionId: replacement.interactionId,
      },
    });
    this.telemetry.requestCreated(replacement);
    await this.host.emit({
      type: SessionEventType.WorkspaceHookReviewRequested,
      payload: { request: replacement },
    });
    if (replacement.summary.pendingCount === 0) {
      this.registry.closeWithoutDecision(
        toWorkspaceHookReviewTarget(replacement),
      );
      await this.host.emit({
        type: SessionEventType.WorkspaceHookReviewSettled,
        payload: {
          interactionId: replacement.interactionId,
          state: "resolved",
        },
      });
    }
    return nextFlow;
  }

  /**
   * Re-open the review when the current session has no pending flow after a revoke.
   *
   * Opened only when pending items truly exist. The toggle only controls running, trust only controls admission; so configured-disabled
   * declarations in the current review snapshot must also keep their inline trust entry. Opening goes through
   * openOrReuseFlow, the same path as the first ask, so the established semantics of generation / reviewFlowId /
   * interactionId do not change.
   */
  private async openReviewFlowForNewPendingItems(
    snapshot: WorkspaceHookBundleSnapshot,
  ): Promise<WorkspaceHookReviewFlow | undefined> {
    const evaluation = this.coordinator.evaluateSnapshot({
      snapshot,
    });
    const hasPending = evaluation.items.some(
      (item) => item.admissionClass === "pending",
    );
    if (!hasPending) return undefined;
    const flow = await this.openOrReuseFlow(snapshot, evaluation);
    // Supervision is mandatory: otherwise the flow dies silently at timeout and the panel breaks permanently (see the superviseFlow comment).
    // Deliberately not awaited here - the revoke command must not be blocked by the 10-minute review deadline;
    // the catch is a backstop against unhandled rejection; the flow ending itself raises no error that must bubble to the caller.
    void this.superviseFlow(flow).catch(() => undefined);
    return flow;
  }

  private async openOrReuseFlow(
    snapshot: WorkspaceHookBundleSnapshot,
    evaluation: WorkspaceHookSnapshotEvaluation,
  ): Promise<WorkspaceHookReviewFlow> {
    const current = this.registry.getCurrentFlow(this.sessionId);
    if (
      current?.state.state === "pending" &&
      current.request.bundleDigest === snapshot.bundleDigest
    ) {
      return current;
    }
    this.reviewFlowId ??= `workspace-hook-review:${this.createId()}`;
    const request = this.buildRequest(snapshot, evaluation, {
      reviewFlowId: this.reviewFlowId,
      generation: this.generation + 1,
    });
    this.generation = request.generation;
    const flow = this.registry.open(request);
    this.telemetry.requestCreated(request);
    await this.host.emit({
      type: SessionEventType.WorkspaceHookReviewRequested,
      payload: { request },
    });
    return flow;
  }

  private buildRequest(
    snapshot: WorkspaceHookBundleSnapshot,
    evaluation: WorkspaceHookSnapshotEvaluation,
    flow: { reviewFlowId: string; generation: number },
  ): WorkspaceHookReviewRequestPayload {
    return buildWorkspaceHookReviewRequest({
      snapshot,
      evaluation,
      workspaceKey: this.externalWorkspaceIdentity(snapshot),
      ...flow,
      sessionId: this.sessionId,
      host: this.host,
      now: this.now,
      createId: this.createId,
    });
  }

  private async applyPersistentTrust(
    reviewItemIds: readonly string[],
  ): Promise<{ grantedRecordCount?: number }> {
    const snapshot = this.admission.getCurrentSnapshot();
    this.coordinator.assertPersistentTrustMutationAllowed(
      snapshot.workspaceIdentity,
    );
    const records = createWorkspaceHookTrustRecords({
      snapshot,
      reviewItemIds,
      grantedAt: new Date(this.now()).toISOString(),
      ...(this.appVersion ? { appVersion: this.appVersion } : {}),
    });
    const file = await (await this.store).grant(records);
    this.coordinator.replacePersistentTrustRecords(file.records, {
      status: "ok",
    });
    return { grantedRecordCount: records.length };
  }

  private enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation, operation);
    this.mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * Soft gate: re-evaluate pending state after a mutation completes and emit AdmissionUpdated.
   *
   * Same measure as admission: configuredEnabled && admissionClass === "pending".
   * Emitted even at pendingCount === 0, so the projection clears the banner by it.
   * Via admission invalidate -> triggers refreshEvaluation inside evaluateDispatch;
   * here the coordinator re-evaluates the snapshot directly, same source as admission.emitAdmissionState.
   */
  private async emitAdmissionUpdatedAfterMutation(): Promise<void> {
    const snapshot = this.admission.getCurrentSnapshot();
    const evaluation = this.coordinator.evaluateSnapshot({ snapshot });
    const pendingCount = evaluation.items.filter(
      (item) => item.configuredEnabled && item.admissionClass === "pending",
    ).length;
    await this.host.emit({
      type: SessionEventType.WorkspaceHookAdmissionUpdated,
      payload: {
        pendingCount,
        bundleDigest: snapshot.bundleDigest,
        workspaceIdentity: this.externalWorkspaceIdentity(snapshot),
      },
    });
  }
}
