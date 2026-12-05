export interface ManualClaimReleaseRepo {
  get(
    automationId: string,
  ): Promise<{ workspaceKey: string } | null>;
  getRun(runId: string): Promise<{ workspaceKey: string } | null>;
  releaseManualClaim(automationId: string, workspaceKey: string): Promise<void>;
}

export interface ManualClaimReleaseParams {
  repo: ManualClaimReleaseRepo;
  automationId: string;
  runId: string;
  workspaceKey?: string;
  logError: (message: string) => void;
}

export async function releaseManualClaimForSettledRun(
  params: ManualClaimReleaseParams,
): Promise<void> {
  const releaseWorkspaceKey =
    params.workspaceKey ??
    (await params.repo.getRun(params.runId).then((run) => run?.workspaceKey)) ??
    (await params.repo.get(params.automationId).then((automation) => automation?.workspaceKey));
  if (!releaseWorkspaceKey) {
    params.logError(
      `manual claim release skipped: workspaceKey missing automation=${params.automationId} runId=${params.runId}`,
    );
    return;
  }
  // After a scheduler restart / inFlight loss, a late report from main may still arrive; the manual
  // single-flight lock must recover the workspaceKey from the run ledger or the automation, or it would stick until stale reclamation.
  await params.repo.releaseManualClaim(params.automationId, releaseWorkspaceKey);
}

export async function settleManualClaimForDispatchResult(
  params: ManualClaimReleaseParams & { ok: boolean },
): Promise<void> {
  // host ok only means prompt accepted/queued; the real terminal state is closed by the host subscription;
  // scheduler releases the manual claim only when dispatch failed and no turn is left to await.
  if (params.ok) return;
  await releaseManualClaimForSettledRun(params);
}
