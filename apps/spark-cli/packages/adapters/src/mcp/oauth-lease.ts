import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { acquireFileLock } from "@spark/shared/node";
import { SPARK_FILE_LOCK_TIMEOUT_ERROR_CODE } from "@spark/shared";
import type { SharedSparkCredentialStore } from "../auth/shared-credentials.js";
import { isRecord, mcpOAuthCredentialKey } from "./oauth-credentials.js";

export const MCP_OAUTH_PENDING_AUTHORIZATION_KEY = "pending_authorization";

/**
 * The contended-wait budget for an authorization lease.
 *
 * It cannot be 0: under contention \`acquireFileLock\` first checks \`elapsed >= maxWaitMs\` and only then tries to reclaim an
 * abandoned lock. A zero wait would time out directly and never run the owner-dead check; after the lock-holding process crashes, authorization
 * would be permanently unavailable. A short budget guarantees "at least one owner-dead reclaim before failure" while keeping the follower's
 * extra delay at a level unnoticeable in a human authorization flow.
 */
const AUTHORIZATION_LEASE_MAX_WAIT_MS = 250;
const AUTHORIZATION_LEASE_RETRY_DELAYS_MS = [25] as const;
const AUTHORIZATION_LEASE_OWNERLESS_GRACE_MS = 100;

export interface McpOAuthAuthorizationLease {
  attemptId: string;
  release(): Promise<void>;
}

/**
 * The lease file path.
 *
 * The basename allows only hash and hyphens: a credential key prefix looks like \`mcp:oauth:<hash>\`, and the colon is
 * illegal in Windows file names; splicing it directly into a path would break the whole authorization flow on Windows.
 */
export function resolveAuthorizationLeasePath(
  credentialsFilePath: string,
  keyPrefix: string,
): string {
  return join(dirname(credentialsFilePath), `${sanitizeKeyPrefix(keyPrefix)}.authz`);
}

export function sanitizeKeyPrefix(keyPrefix: string): string {
  return keyPrefix.replaceAll(/[^a-zA-Z0-9-]/g, "-");
}

/**
 * Tries to become the authorization leader. Returns \`undefined\` when the race is lost (the caller turns follower); never blocks waiting.
 *
 * Same-process races are also covered by \`mkdir\`'s mutual exclusion: the second caller's \`mkdir\` gets EEXIST, and the
 * owner PID it then reads is its own live process, so it does not wrongly reclaim and correctly degrades to follower. No extra
 * in-process registry is needed.
 */
export async function tryAcquireAuthorizationLease(input: {
  credentialsFilePath: string;
  keyPrefix: string;
}): Promise<McpOAuthAuthorizationLease | undefined> {
  const leasePath = resolveAuthorizationLeasePath(input.credentialsFilePath, input.keyPrefix);
  try {
    const release = await acquireFileLock(
      leasePath,
      AUTHORIZATION_LEASE_RETRY_DELAYS_MS,
      AUTHORIZATION_LEASE_OWNERLESS_GRACE_MS,
      AUTHORIZATION_LEASE_MAX_WAIT_MS,
    );
    return {
      attemptId: randomBytes(16).toString("hex"),
      release,
    };
  } catch (error) {
    if (getErrorCode(error) === SPARK_FILE_LOCK_TIMEOUT_ERROR_CODE) return undefined;
    // EACCES/EPERM mean the credential directory is not writable; interactive authorization cannot succeed anyway, so this must be reported, not silently degraded.
    throw error;
  }
}

export interface PendingAuthorizationRecord {
  attemptId: string;
  authorizationUrl: string;
  baselineGeneration?: string;
  expiresAt: number;
  state: string;
}

interface StoredPendingAuthorization {
  attempt_id: string;
  authorization_url: string;
  baseline_generation?: string;
  expires_at: number;
  state: string;
}

export async function publishPendingAuthorization(
  credentialStore: SharedSparkCredentialStore,
  keyPrefix: string,
  record: PendingAuthorizationRecord,
): Promise<void> {
  const stored: StoredPendingAuthorization = {
    attempt_id: record.attemptId,
    authorization_url: record.authorizationUrl,
    ...(record.baselineGeneration === undefined
      ? {}
      : { baseline_generation: record.baselineGeneration }),
    expires_at: record.expiresAt,
    state: record.state,
  };
  await credentialStore.save(pendingKey(keyPrefix), JSON.stringify(stored));
}

/** Reads pending; an expired one counts as absent (the TTL is only for display judgment, not lock-ownership semantics).*/
export async function loadPendingAuthorization(
  credentialStore: SharedSparkCredentialStore,
  keyPrefix: string,
  now = Date.now(),
): Promise<PendingAuthorizationRecord | undefined> {
  const raw = await credentialStore.load(pendingKey(keyPrefix));
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (
    !isRecord(parsed) ||
    typeof parsed.attempt_id !== "string" ||
    typeof parsed.authorization_url !== "string" ||
    typeof parsed.state !== "string" ||
    typeof parsed.expires_at !== "number"
  ) {
    return undefined;
  }
  if (parsed.expires_at <= now) return undefined;
  return {
    attemptId: parsed.attempt_id,
    authorizationUrl: parsed.authorization_url,
    ...(typeof parsed.baseline_generation === "string"
      ? { baselineGeneration: parsed.baseline_generation }
      : {}),
    expiresAt: parsed.expires_at,
    state: parsed.state,
  };
}

/**
 * Deletes only the pending published by this attempt.
 *
 * Deletion must CAS by attempt: an old leader's unconditional \`finally\` delete would erase the pending a new leader just published,
 * and followers would immediately lose the authorization URL. Read the current value to confirm ownership, then compare-and-delete by the original value.
 */
export async function deletePendingAuthorizationIfOwned(
  credentialStore: SharedSparkCredentialStore,
  keyPrefix: string,
  attemptId: string,
): Promise<boolean> {
  const key = pendingKey(keyPrefix);
  const raw = await credentialStore.load(key);
  if (!raw) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // An unparseable leftover value is cleaned only when it really is the current value.
    return await credentialStore.deleteIfValue(key, raw);
  }
  if (!isRecord(parsed) || parsed.attempt_id !== attemptId) return false;
  return await credentialStore.deleteIfValue(key, raw);
}

function pendingKey(keyPrefix: string): string {
  return mcpOAuthCredentialKey(keyPrefix, MCP_OAUTH_PENDING_AUTHORIZATION_KEY);
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}
