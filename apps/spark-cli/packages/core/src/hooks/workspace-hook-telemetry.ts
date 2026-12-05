import { createHash } from "node:crypto";
import type { Logger, WorkspaceHookReasonCode } from "@spark/contracts";

export type WorkspaceHookTelemetryEvent =
  | "workspace_hook.feature_disabled"
  | "workspace_hook.review_request_created"
  | "workspace_hook.trust_selected"
  | "workspace_hook.review_timeout"
  | "workspace_hook.review_superseded"
  | "workspace_hook.snapshot_mismatch"
  | "workspace_hook.policy_blocked"
  | "workspace_hook.trust_store_failure"
  | "workspace_hook.toggle_failure"
  | "workspace_hook.config_rebuild_failure"
  // revoke needs dedicated observation: when investigating "the panel is invalid after revoking", the logs must show
  // whether the revocation succeeded and tell whether a later failure belongs to the revocation or the authorization, otherwise locating it is slow.
  | "workspace_hook.revoked"
  | "workspace_hook.stale_response";

export interface WorkspaceHookTelemetryFields {
  workspaceIdentity?: string;
  bundleDigest?: string;
  declarationDigest?: string;
  reasonCode?: WorkspaceHookReasonCode;
  source?: string;
  action?: string;
  generation?: number;
  /**
   * The errorMessage passed in by the caller must be passed through: otherwise the original error is silently dropped at emit time,
   * only the reasonCode is left in the logs, and the real cause cannot be located in practice.
   * It carries only the domain error's own short message, and does not carry commands, script content or the Trust payload.
   */
  errorMessage?: string;
  /**
   * Diagnostic of the number of Trust records written to disk: when the store writes fewer than the declarations selected, decisionAccepted
   * did not throw), and the logs cannot tell whether the request carried fewer items or the write stage lost records.
   *
   * requestItemCount / requestEnabledCount record the number of items the review request actually carried;
   * grantedRecordCount records the number actually written this time. If the three do not match, something was silently lost.
   */
  requestItemCount?: number;
  requestEnabledCount?: number;
  grantedRecordCount?: number;
  /** The number of declarations actually revoked by revoke (separate from grantedRecordCount, to avoid mixing semantics).*/
  revokedCount?: number;
}

const MAX_TELEMETRY_ERROR_MESSAGE_LENGTH = 300;

/**
 * Workspace Hook observation uniformly reuses the existing Logger Port.
 * Only a stable reason, generation and digest are sent, and no command, script content, path or Trust payload is sent.
 */
export function emitWorkspaceHookTelemetry(
  logger: Logger | undefined,
  event: WorkspaceHookTelemetryEvent,
  fields: WorkspaceHookTelemetryFields = {},
): void {
  if (!logger) return;
  logger.info("Workspace Hook Trust telemetry", {
    event,
    module: "workspace_hook_trust",
    ...(fields.workspaceIdentity
      ? { workspaceIdentityDigest: workspaceIdentitySummary(fields.workspaceIdentity) }
      : {}),
    ...(fields.bundleDigest ? { bundleDigest: digestSummary(fields.bundleDigest) } : {}),
    ...(fields.declarationDigest
      ? { declarationDigest: digestSummary(fields.declarationDigest) }
      : {}),
    ...(fields.reasonCode ? { reasonCode: fields.reasonCode } : {}),
    ...(fields.source ? { source: fields.source } : {}),
    ...(fields.action ? { action: fields.action } : {}),
    ...(fields.generation === undefined ? {} : { generation: fields.generation }),
    ...(fields.errorMessage
      ? { errorMessage: fields.errorMessage.slice(0, MAX_TELEMETRY_ERROR_MESSAGE_LENGTH) }
      : {}),
    ...(fields.requestItemCount === undefined ? {} : { requestItemCount: fields.requestItemCount }),
    ...(fields.requestEnabledCount === undefined
      ? {}
      : { requestEnabledCount: fields.requestEnabledCount }),
    ...(fields.grantedRecordCount === undefined
      ? {}
      : { grantedRecordCount: fields.grantedRecordCount }),
    ...(fields.revokedCount === undefined ? {} : { revokedCount: fields.revokedCount }),
  });
}

export function digestSummary(value: string): string {
  return value.length <= 12 ? value : value.slice(0, 12);
}

/**
 * A short SHA-256 digest of the workspace identity.
 *
 * This implementation's identity is the absolute path, and the plaintext requires that telemetry not upload
 * the full workspace path or record the source path, so any text that is to enter telemetry
 * (including a domain error's message) must be redacted through this first, rather than relying on downstream filtering.
 */
export function workspaceIdentitySummary(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}
