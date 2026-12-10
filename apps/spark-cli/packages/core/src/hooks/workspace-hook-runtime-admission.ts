import type {
  Logger,
  WorkspaceHookBundleSnapshot,
  WorkspaceHookReasonCode,
  WorkspaceHookScriptEntry,
  WorkspaceHookSecurityRevision,
} from "@spark/contracts";
import type { WorkspaceHookTrustCoordinator } from "./workspace-hook-trust-coordinator.js";
import {
  emitWorkspaceHookTelemetry,
  type WorkspaceHookTelemetryEvent,
  type WorkspaceHookTelemetryFields,
} from "./workspace-hook-telemetry.js";
import type { WorkspaceHookSnapshotEvaluation } from "./workspace-hook-trust-types.js";

export type WorkspaceHookActivationSource = "startup" | "resume" | "fork" | "clear" | "compact";

export interface WorkspaceHookDispatchInput {
  /** Compatibility assertion for callers that hold a bundle target. Runtime registrations omit it. */
  bundleDigest?: string;
  hookDeclarationDigest: string;
  reviewItemId: string;
}

export type WorkspaceHookDispatchDecision =
  | { allowed: true }
  | {
      allowed: false;
      reasonCode: WorkspaceHookReasonCode;
      skipLifecycle?: boolean;
    };

// Soft gate: after the admission layer finishes evaluating, report the pending state through this port.
// pendingCount = the number of declarations with configuredEnabled && admissionClass === "pending".
// pendingCount === 0 must also be reported (so the projection layer can clear the banner).
export interface WorkspaceHookAdmissionState {
  pendingCount: number;
  bundleDigest: string;
  workspaceIdentity?: string;
}

export type WorkspaceHookAdmissionStateCallback = (state: WorkspaceHookAdmissionState) => void;

/** The I/O port that reads entry script state (D24); in production bootstrap injects shared's readWorkspaceHookScriptState.*/
export type WorkspaceHookScriptStateReader = (
  cwd: string,
  path: string,
  signal?: AbortSignal,
) => Promise<WorkspaceHookScriptEntry["state"]>;

export interface WorkspaceHookRuntimeAdmissionPort {
  activate(source: WorkspaceHookActivationSource, signal?: AbortSignal): Promise<void>;
  evaluateDispatch(input: WorkspaceHookDispatchInput): WorkspaceHookDispatchDecision;
  /** After evaluateDispatch allows and before the process is created, re-check the entry script under the actual cwd (D24).*/
  verifyScriptEntry(input: {
    reviewItemId: string;
    cwd: string;
    signal?: AbortSignal;
  }): Promise<WorkspaceHookDispatchDecision>;
  getCurrentSnapshot(): WorkspaceHookBundleSnapshot;
  replaceSnapshot(snapshot: WorkspaceHookBundleSnapshot): void;
  invalidate(reasonCode: WorkspaceHookReasonCode): void;
}

export interface WorkspaceHookRuntimeAdmissionOptions {
  coordinator: WorkspaceHookTrustCoordinator;
  enabled?: boolean;
  logger?: Logger;
  ready: Promise<void>;
  /** Soft gate: after activate() finishes evaluating, call back to report the pending state*/
  onAdmissionStateChanged?: WorkspaceHookAdmissionStateCallback;
  /** When absent, a Hook with an entry always fails closed.*/
  readScriptState?: WorkspaceHookScriptStateReader;
  snapshot: WorkspaceHookBundleSnapshot;
}

export class WorkspaceHookRuntimeAdmission implements WorkspaceHookRuntimeAdmissionPort {
  private readonly coordinator: WorkspaceHookTrustCoordinator;
  private readonly enabled: boolean;
  private readonly logger?: Logger;
  private readonly ready: Promise<void>;
  private readonly onAdmissionStateChanged?: WorkspaceHookAdmissionStateCallback;
  private readonly readScriptState?: WorkspaceHookScriptStateReader;
  private snapshot: WorkspaceHookBundleSnapshot;
  private readonly entriesByReviewItemId = new Map<string, string>();
  private evaluation?: WorkspaceHookSnapshotEvaluation;
  private validatedRevision?: WorkspaceHookSecurityRevision;
  private invalidatedReason?: WorkspaceHookReasonCode;
  private readonly emittedTelemetry = new Set<string>();
  private activated = false;
  private bootstrapFailed = false;

  constructor(options: WorkspaceHookRuntimeAdmissionOptions) {
    this.coordinator = options.coordinator;
    this.enabled = options.enabled ?? true;
    this.logger = options.logger;
    this.ready = options.ready;
    this.onAdmissionStateChanged = options.onAdmissionStateChanged;
    this.readScriptState = options.readScriptState;
    this.snapshot = options.snapshot;
    this.indexSnapshot(options.snapshot);
  }

  async activate(source: WorkspaceHookActivationSource, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    if (!this.enabled) {
      if (!this.activated) {
        this.activated = true;
        this.emitTelemetryOnce("workspace_hook.feature_disabled", {
          workspaceIdentity: this.snapshot.workspaceIdentity,
          reasonCode: "workspace_hooks_feature_disabled",
          source,
        });
        // When the feature is off pendingCount = 0, and the report clears the state
        this.emitAdmissionState();
      }
      return;
    }
    if (!this.activated) {
      try {
        await waitForWorkspaceHookAdmission(this.ready, signal);
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        // A Trust store bootstrap failure must not widen the execution surface; the main task and Hooks from other sources can still continue.
        this.bootstrapFailed = true;
      }
      this.activated = true;
    }
    this.safeRefreshEvaluation();
    // Soft gate: do not wait for review, and report the pending state directly for the projection layer to use
    this.emitAdmissionState();
  }

  evaluateDispatch(input: WorkspaceHookDispatchInput): WorkspaceHookDispatchDecision {
    if (!this.matchesSnapshot(input)) {
      this.emitTelemetryOnce("workspace_hook.snapshot_mismatch", {
        workspaceIdentity: this.snapshot.workspaceIdentity,
        reasonCode: "workspace_hooks_snapshot_mismatch",
        bundleDigest: input.bundleDigest,
        declarationDigest: input.hookDeclarationDigest,
      });
      return {
        allowed: false,
        reasonCode: "workspace_hooks_snapshot_mismatch",
      };
    }
    if (this.invalidatedReason) {
      return { allowed: false, reasonCode: this.invalidatedReason };
    }
    if (!this.activated) {
      return { allowed: false, reasonCode: "workspace_hooks_pending_trust" };
    }
    if (!this.enabled) {
      return { allowed: false, reasonCode: "workspace_hooks_feature_disabled" };
    }
    if (this.bootstrapFailed) {
      this.emitTelemetryOnce("workspace_hook.trust_store_failure", {
        workspaceIdentity: this.snapshot.workspaceIdentity,
        reasonCode: "workspace_hooks_trust_store_corrupt",
      });
      return {
        allowed: false,
        reasonCode: "workspace_hooks_trust_store_corrupt",
      };
    }
    if (
      !this.validatedRevision ||
      !this.coordinator.validateSecurityRevision(
        this.snapshot.workspaceIdentity,
        this.validatedRevision,
      )
    ) {
      // The lazy refresh once updated only the evaluation and failed to send the admission state - after an external write to the Trust store
      // (such as Settings pretrust) bumped the revision, the banner's pendingCount stayed at the old value until the next
      // activate. After a refresh it must be resent (pendingCount === 0 is also sent, to clear the banner).
      this.refreshEvaluation();
      this.emitAdmissionState();
    }
    const item = this.evaluation?.items.find(
      (candidate) => candidate.reviewItemId === input.reviewItemId,
    );
    if (!item || item.hookDeclarationDigest !== input.hookDeclarationDigest) {
      this.emitTelemetryOnce("workspace_hook.snapshot_mismatch", {
        workspaceIdentity: this.snapshot.workspaceIdentity,
        bundleDigest: this.snapshot.bundleDigest,
        declarationDigest: input.hookDeclarationDigest,
        reasonCode: "workspace_hooks_snapshot_mismatch",
      });
      return {
        allowed: false,
        reasonCode: "workspace_hooks_snapshot_mismatch",
      };
    }
    if (item.effectiveRunnable) return { allowed: true };
    const reasonCode = item.reasonCode ?? "workspace_hooks_blocked_untrusted";
    if (reasonCode === "workspace_hooks_blocked_by_policy") {
      this.emitTelemetryOnce("workspace_hook.policy_blocked", {
        workspaceIdentity: this.snapshot.workspaceIdentity,
        bundleDigest: this.snapshot.bundleDigest,
        declarationDigest: item.hookDeclarationDigest,
        reasonCode,
      });
    }
    return {
      allowed: false,
      reasonCode,
      ...(!item.configuredEnabled ? { skipLifecycle: true } : {}),
    };
  }

  /**
   * Fix ZP-20261110-06: Trust bound the script content only at discovery, so replacing or deleting an already trusted script during a session would still be executed.
   * Before every dispatch it is re-read under the actual cwd, and a difference from the snapshot record blocks it; the snapshot is not hot-replaced,
   * and the next session computes the digest from the content at that time.
   */
  async verifyScriptEntry(input: {
    reviewItemId: string;
    cwd: string;
    signal?: AbortSignal;
  }): Promise<WorkspaceHookDispatchDecision> {
    const entry = this.snapshot.hooks.find(
      (candidate) => candidate.reviewItemId === input.reviewItemId,
    );
    if (!entry) return { allowed: false, reasonCode: "workspace_hooks_snapshot_mismatch" };
    const recorded = entry.scriptEntry;
    if (!recorded) return { allowed: true };
    if (recorded.state.kind !== "file" || !this.readScriptState) {
      return { allowed: false, reasonCode: "workspace_hook_script_unavailable" };
    }
    const current = await this.readScriptState(input.cwd, recorded.path, input.signal);
    if (current.kind === "file" && current.sha256 === recorded.state.sha256) {
      return { allowed: true };
    }
    const reasonCode =
      current.kind === "file"
        ? "workspace_hook_declaration_changed"
        : "workspace_hook_script_unavailable";
    this.logger?.warn("Workspace Hook script verification blocked dispatch", {
      event: "workspace_hook.script_verification_blocked",
      module: "core.hooks",
      reasonCode,
      currentState: current.kind,
    });
    return { allowed: false, reasonCode };
  }

  getCurrentSnapshot(): WorkspaceHookBundleSnapshot {
    return this.snapshot;
  }

  replaceSnapshot(snapshot: WorkspaceHookBundleSnapshot): void {
    if (snapshot.workspaceIdentity !== this.snapshot.workspaceIdentity) {
      // Invariant: the caller may only replace the current snapshot with a snapshot of the same workspaceIdentity. Replacing across identities
      // means the caller has confused the workspace boundary - this is a programming error rather than a runtime condition, so it throws
      // instead of a silent no-op or returning a soft result (fail-loud). The caller must:
      //   1. finish its own write commit before the call (this Runtime does not roll back external writes);
      //   2. wrap this call in try/catch - the exception thrown must not bubble up to the turn level.
      // The only current caller: the toggle path of workspace-hook-review-controller.ts,
      // whose writeCommitted logic already meets the conditions above. A new caller must handle this exception separately at the call site.
      throw new Error("Cannot replace a Workspace Hook snapshot across workspace identities");
    }
    this.snapshot = snapshot;
    this.entriesByReviewItemId.clear();
    this.indexSnapshot(snapshot);
    this.evaluation = undefined;
    this.validatedRevision = undefined;
    this.invalidatedReason = undefined;
    if (this.activated) {
      this.refreshEvaluation();
      this.emitAdmissionState();
    }
  }

  invalidate(reasonCode: WorkspaceHookReasonCode): void {
    this.invalidatedReason = reasonCode;
    this.evaluation = undefined;
    this.validatedRevision = undefined;
  }

  private indexSnapshot(snapshot: WorkspaceHookBundleSnapshot): void {
    for (const entry of snapshot.hooks) {
      this.entriesByReviewItemId.set(entry.reviewItemId, entry.hookDeclarationDigest);
    }
  }

  private matchesSnapshot(input: WorkspaceHookDispatchInput): boolean {
    return (
      (input.bundleDigest === undefined || input.bundleDigest === this.snapshot.bundleDigest) &&
      this.entriesByReviewItemId.get(input.reviewItemId) === input.hookDeclarationDigest
    );
  }

  // Soft gate: report the pending state. pendingCount = configuredEnabled && admissionClass === "pending".
  private emitAdmissionState(): void {
    if (!this.onAdmissionStateChanged) return;
    const evaluation = this.evaluation;
    const pendingCount = evaluation
      ? evaluation.items.filter(
          (item) => item.configuredEnabled && item.admissionClass === "pending",
        ).length
      : 0;
    this.onAdmissionStateChanged({
      pendingCount,
      bundleDigest: this.snapshot.bundleDigest,
      ...(this.snapshot.workspaceIdentity
        ? { workspaceIdentity: this.snapshot.workspaceIdentity }
        : {}),
    });
  }

  private emitTelemetryOnce(
    event: WorkspaceHookTelemetryEvent,
    fields: WorkspaceHookTelemetryFields,
  ): void {
    const key = [
      event,
      fields.reasonCode,
      fields.bundleDigest,
      fields.declarationDigest,
      fields.source,
    ].join(":");
    if (this.emittedTelemetry.has(key)) return;
    this.emittedTelemetry.add(key);
    emitWorkspaceHookTelemetry(this.logger, event, fields);
  }

  private refreshEvaluation(): void {
    if (!this.enabled || this.bootstrapFailed || this.invalidatedReason) return;
    const evaluation = this.coordinator.evaluateSnapshot({ snapshot: this.snapshot });
    this.evaluation = evaluation;
    this.validatedRevision = { ...evaluation.securityRevision };
  }

  /**
   * refreshEvaluation calls coordinator.evaluateSnapshot,
   * which throws when the persisted state is malformed (zod parse failure). That exception must not bubble straight out of activate ->
   * runSessionStartHooks -> the whole turn, which would make user/plugin Hooks fail along with it, and retry on every round
   * (the file's own comment also says "the main task and Hooks from other sources can still continue").
   *
   * By contrast the evaluateDispatch path is already covered by the try/catch of resolveHookRunAdmission,
   * and the activate path must have equivalent cover: after catching, set bootstrapFailed=true - fail-closed,
   * evaluateDispatch returns workspace_hooks_trust_store_corrupt on hitting the flag and refuses to execute,
   * and refreshEvaluation itself is short-circuited by the flag and no longer retries. The turn keeps advancing, and non-workspace Hooks are unaffected.
   */
  private safeRefreshEvaluation(): void {
    if (!this.enabled || this.bootstrapFailed || this.invalidatedReason) return;
    try {
      this.refreshEvaluation();
    } catch {
      this.bootstrapFailed = true;
      this.evaluation = undefined;
      this.validatedRevision = undefined;
    }
  }
}

function waitForWorkspaceHookAdmission<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new Error("Workspace Hook admission aborted"));
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

export function createWorkspaceHookRuntimeAdmission(
  options: WorkspaceHookRuntimeAdmissionOptions,
): WorkspaceHookRuntimeAdmission {
  return new WorkspaceHookRuntimeAdmission(options);
}
