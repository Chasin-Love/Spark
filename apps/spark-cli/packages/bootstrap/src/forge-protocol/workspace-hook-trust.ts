import { resolve } from "node:path";
import { workspaceHookPolicySchema } from "@spark/contracts";
import { resolveWorkspaceHookTrustIdentityForWorkspace } from "@spark/adapters/config";
import type { WorkspaceHookPolicyProvider } from "@spark/core";
import {
  sparkWorkspaceHookTrustGrantParamsSchema,
  sparkWorkspaceHookTrustGrantReasonCodeSchema,
  sparkWorkspaceHookTrustGrantResultSchema,
  type SparkWorkspaceHookTrustGrantReasonCode,
  type SparkWorkspaceHookTrustGrantResult,
} from "@spark/shared";
import {
  grantWorkspaceHookTrust,
  type WorkspaceHookTrustCliStatus,
} from "../workspace-hook-trust-cli.js";

type GrantWorkspaceHookTrust = typeof grantWorkspaceHookTrust;

/**
 * The workspace-level Trust authority when there is no task/session.
 *
 * A trusted Host may only submit the exact bundle/declaration Settings saw; before real authorization the Agent still
 * re-discovers the canonical snapshot. No hidden task is created here, and record content offered directly by the UI is not accepted.
 */
export async function grantWorkspaceHookTrustForProtocol(
  rawParams: unknown,
  dependencies: {
    appVersion?: string;
    grant?: GrantWorkspaceHookTrust;
    policyProvider: WorkspaceHookPolicyProvider;
  },
): Promise<SparkWorkspaceHookTrustGrantResult> {
  const params = sparkWorkspaceHookTrustGrantParamsSchema.parse(rawParams);
  const grant = dependencies.grant ?? grantWorkspaceHookTrust;
  // Enterprise policy is evaluated by Trust identity (D23): a managed worktree shares the same policy judgment as its source repo,
  // consistent with the record key the later grant writes.
  const workspaceIdentity = await resolveWorkspaceHookTrustIdentityForWorkspace({
    workspacePath: resolve(params.workspace.workspacePath),
    ...(params.workspace.workspaceIdentity?.trim()
      ? { workspaceIdentity: params.workspace.workspaceIdentity.trim() }
      : {}),
  });
  const policyRejection = getPolicyRejectionReason(
    dependencies.policyProvider,
    workspaceIdentity,
  );
  if (policyRejection) {
    return sparkWorkspaceHookTrustGrantResultSchema.parse({
      accepted: false,
      reasonCode: policyRejection,
    });
  }
  try {
    const status = await grant({
      workspacePath: params.workspace.workspacePath,
      ...(params.workspace.workspaceIdentity
        ? { workspaceIdentity: params.workspace.workspaceIdentity }
        : {}),
      bundleDigest: params.bundleDigest,
      hookDeclarationDigests: [params.hookDeclarationDigest],
      ...(dependencies.appVersion ? { appVersion: dependencies.appVersion } : {}),
    });
    return sparkWorkspaceHookTrustGrantResultSchema.parse(
      didGrantExactDeclaration(status, params.hookDeclarationDigest)
        ? { accepted: true }
        : { accepted: false, reasonCode: toPublicReasonCode(status.reasonCode) },
    );
  } catch (error) {
    return sparkWorkspaceHookTrustGrantResultSchema.parse({
      accepted: false,
      reasonCode: toPublicReasonCode(error),
    });
  }
}

function getPolicyRejectionReason(
  policyProvider: WorkspaceHookPolicyProvider,
  workspaceIdentity: string,
): SparkWorkspaceHookTrustGrantReasonCode | undefined {
  try {
    const policy = workspaceHookPolicySchema.parse(
      policyProvider.getPolicy(workspaceIdentity),
    );
    if (policy.mode === "user_decides") return undefined;
    return policy.mode === "allow_trusted_only"
      ? "workspace_hooks_policy_requires_pretrust"
      : "workspace_hooks_blocked_by_policy";
  } catch {
    // The Settings no-session path once wrote the Trust store directly after re-discovery, bypassing the trusted
    // embedder policy. When the policy provider throws, it must still fail closed, never falling back to default-grantable.
    return "workspace_hooks_blocked_by_policy";
  }
}

function toPublicReasonCode(error: unknown): SparkWorkspaceHookTrustGrantReasonCode {
  const candidate = error instanceof Error ? error.message : error;
  const parsed = sparkWorkspaceHookTrustGrantReasonCodeSchema.safeParse(candidate);
  if (parsed.success) return parsed.data;

  // The underlying Error.message was once placed straight into reasonCode, leaking absolute config paths and
  // usernames across the Agent/Host/UI protocol boundary. Unknown exceptions may only converge to public stable codes, never pass text through.
  return "workspace_hooks_config_unreadable";
}

function didGrantExactDeclaration(
  status: WorkspaceHookTrustCliStatus,
  hookDeclarationDigest: string,
): boolean {
  return status.items.some(
    (item) =>
      item.hookDeclarationDigest === hookDeclarationDigest &&
      item.trustState === "trusted_persistent",
  );
}
