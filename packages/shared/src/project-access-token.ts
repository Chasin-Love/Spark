import { z } from "zod";
import { projectTokenSuccessCodeSchema } from "./project-access-token-response.js";
import type { ApiKeyCreationUsageScene } from "./api-key-usage-scene.js";

const SECOND_MS = 1_000;
const REFRESH_LEAD_MS = 120 * SECOND_MS;
const REFRESH_JITTER_MS = 60 * SECOND_MS;
const REFRESH_RETRY_BACKOFF_MS = 5 * SECOND_MS;

const responseSchema = z.preprocess(
  (raw) => {
    if (
      raw &&
      typeof raw === "object" &&
      "data" in raw &&
      raw.data &&
      typeof raw.data === "object" &&
      !("enable" in raw.data)
    ) {
      return { ...raw, data: { ...raw.data, enable: true } };
    }
    return raw;
  },
  z.object({
    code: projectTokenSuccessCodeSchema,
    data: z.discriminatedUnion("enable", [
      z.object({ enable: z.literal(false) }),
      z.object({
        enable: z.literal(true),
        accessToken: z.string().trim().min(1),
        tokenType: z.literal("Bearer"),
        expiresIn: z.number().finite().positive(),
        expiresAt: z.number().finite().positive(),
      }),
    ]),
  }),
);

export interface ProjectAccessTokenScope {
  readonly origin: string;
  readonly family: "bigmodel" | "zai";
  readonly accountId: string;
  readonly organizationId: string;
  readonly projectId: string;
  readonly apiKeyId: string;
  readonly usageScene: ApiKeyCreationUsageScene;
  /** The login lifecycle identifier; it must not use the Token text or the hash of a short-lived Token. */
  readonly loginGeneration: string;
}

export type ProjectAccessTokenResult =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      readonly token: string;
      readonly expiresAt: number;
    };

export class ProjectAccessTokenError extends Error {
  constructor(readonly code: "project_token_invalid_response" | "project_token_scope_invalidated") {
    // The response contains credentials; do not put zod issues, the raw response or a Token into exceptions/logs.
    super(code);
    this.name = "ProjectAccessTokenError";
  }
}

/**
 * The request failure category confirmed by the I/O adapter; keeps only the category and the HTTP status code, and carries no raw response, URL, Token or cause.
 * For the failure code mapping see docs/model-provider-project-access-token.md, 'Token exchange failure error codes'.
 */
export type ProjectAccessTokenRequestFailure =
  | { readonly kind: "network" }
  | { readonly kind: "timeout" }
  | { readonly kind: "http"; readonly status: number; readonly retryAfterMs?: number };

/** Keeps only the rate-limit wait amount, and does not bring the raw response header text into errors or logs. */
export function projectAccessTokenRetryAfterMs(
  value: string | null | undefined,
  now = Date.now(),
): number | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const milliseconds = Number(text) * SECOND_MS;
    return Number.isFinite(milliseconds) ? milliseconds : undefined;
  }
  const timestamp = Date.parse(text);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : undefined;
}

/** A transient fault confirmed by the I/O adapter; carries no raw response, URL, Token or cause. */
export class ProjectAccessTokenTransientError extends Error {
  constructor(readonly failure?: ProjectAccessTokenRequestFailure) {
    super("project_token_transient_failure");
    this.name = "ProjectAccessTokenTransientError";
  }
}

/** A non-transient HTTP status confirmed by the I/O adapter (such as 401/403); keeps only the status code, and does not trigger the old PAT degrade. */
export class ProjectAccessTokenHttpStatusError extends Error {
  readonly failure: ProjectAccessTokenRequestFailure;

  constructor(status: number) {
    super("project_token_http_status");
    this.name = "ProjectAccessTokenHttpStatusError";
    this.failure = { kind: "http", status };
  }
}

export const PROJECT_TOKEN_NETWORK_ERROR_CODE = "project_token_network_error";
export const PROJECT_TOKEN_TIMEOUT_CODE = "project_token_timeout";

/**
 * Only these two fixed codes represent a transient transport fault where 'the request did not get an HTTP response', which can be given to the model retry budget;
 * other transient faults such as 429/5xx keep the existing rules of the PAT issuance layer. See docs/model-provider-project-access-token.md.
 */
export function isProjectTokenTransportFailureCode(code: string): boolean {
  return code === PROJECT_TOKEN_NETWORK_ERROR_CODE || code === PROJECT_TOKEN_TIMEOUT_CODE;
}

/**
 * Cause of the bug: the exchange catch used to flatten network, timeout and 401/403/5xx all into project_token_request_failed,
 * and remote feedback (ZCT-2111046389485834240) could see only the same code, unable to tell a proxy/disconnection from an authentication rejection.
 * Here only the structured category is projected into a fixed code; a status code is not a credential, and an out-of-range value still returns to the uncategorized code.
 */
export function projectAccessTokenRequestFailureCode(
  failure: ProjectAccessTokenRequestFailure | undefined,
): string {
  if (failure?.kind === "network") return PROJECT_TOKEN_NETWORK_ERROR_CODE;
  if (failure?.kind === "timeout") return PROJECT_TOKEN_TIMEOUT_CODE;
  if (
    failure?.kind === "http" &&
    Number.isInteger(failure.status) &&
    failure.status >= 100 &&
    failure.status <= 599
  )
    return `project_token_http_${failure.status}`;
  return "project_token_request_failed";
}

interface CacheEntry {
  fingerprint?: string;
  value?: Extract<ProjectAccessTokenResult, { enabled: true }>;
  refreshAt?: number;
  pending?: Promise<ProjectAccessTokenResult>;
}

/**
 * The pure in-memory state of the account authentication owner, with no network, storage, timer or global singleton.
 * The Host and Standalone each hold an instance; issuance is injected by their existing I/O adapters.
 */
export class ProjectAccessTokenCache {
  readonly #entries = new Map<string, CacheEntry>();
  readonly #now: () => number;
  readonly #random: () => number;
  readonly #onRefreshDeferred?: () => void;

  constructor(
    options: { now?: () => number; random?: () => number; onRefreshDeferred?: () => void } = {},
  ) {
    this.#now = options.now ?? Date.now;
    this.#random = options.random ?? Math.random;
    this.#onRefreshDeferred = options.onRefreshDeferred;
  }

  async resolve(
    scope: ProjectAccessTokenScope,
    issue: (hasValidFallback: () => boolean) => Promise<unknown>,
    rejectedFingerprint?: string,
  ): Promise<ProjectAccessTokenResult> {
    const key = scopeKey(scope);
    let entry = this.#entries.get(key);
    // Clean only the PAT generation that was rejected; a late 401 must not abandon a new credential or interrupt an in-progress exchange.
    if (rejectedFingerprint && entry?.fingerprint === rejectedFingerprint) {
      entry.value = undefined;
      entry.refreshAt = undefined;
    }
    if (entry?.pending) return entry.pending;
    if (entry?.value && this.#now() < Math.min(entry.refreshAt!, entry.value.expiresAt)) {
      return entry.value;
    }
    if (!entry) {
      entry = {};
      this.#entries.set(key, entry);
    }
    const current = entry;
    const startedAt = this.#now();
    // Defer the issuance to a microtask execution, registering pending first, to ensure a synchronous re-entry also generates only one request.
    const pending = Promise.resolve()
      .then(() => {
        // An exit may happen before the issuance microtask; then even the network request of the old login state must not be sent.
        if (this.#entries.get(key) !== current) {
          throw new ProjectAccessTokenError("project_token_scope_invalidated");
        }
        // Whether it can degrade is always judged by the cache owner by the current validity period, and cannot be frozen into a boolean from when the request started.
        return issue(
          () =>
            this.#entries.get(key) === current &&
            current.value !== undefined &&
            this.#now() < current.value.expiresAt,
        );
      })
      .then(async (raw) => {
        if (this.#entries.get(key) !== current) {
          throw new ProjectAccessTokenError("project_token_scope_invalidated");
        }
        const response = responseSchema.safeParse(raw);
        if (!response.success) throw new ProjectAccessTokenError("project_token_invalid_response");
        const data = response.data.data;
        if (!data.enable) {
          this.#entries.delete(key);
          return Object.freeze({ enabled: false } as const);
        }
        // expiresIn is conservatively counted from when the issuance request was sent, and network time must not become extra validity.
        const expiresAt = Math.min(
          data.expiresAt * SECOND_MS,
          startedAt + data.expiresIn * SECOND_MS,
        );
        if (!Number.isFinite(expiresAt) || expiresAt <= this.#now()) {
          throw new ProjectAccessTokenError("project_token_invalid_response");
        }
        const jitter = Math.max(0, Math.min(1, this.#random())) * REFRESH_JITTER_MS;
        const fingerprint = await projectAccessTokenFingerprint(data.accessToken);
        if (this.#entries.get(key) !== current)
          throw new ProjectAccessTokenError("project_token_scope_invalidated");
        current.fingerprint = fingerprint;
        current.value = Object.freeze({
          enabled: true,
          token: data.accessToken,
          expiresAt,
        });
        current.refreshAt = expiresAt - REFRESH_LEAD_MS - jitter;
        return current.value;
      })
      .catch((error: unknown) => {
        if (this.#entries.get(key) !== current)
          throw new ProjectAccessTokenError("project_token_scope_invalidated");
        // Keep only PATs that are still valid and not cleared by the 401 fingerprint; an authentication rejection and a format error must fail.
        // The degrade belongs to the same pending, so all concurrent calls get a consistent result, without extending the original validity.
        if (
          error instanceof ProjectAccessTokenTransientError &&
          current.value &&
          this.#now() < current.value.expiresAt
        ) {
          current.refreshAt = Math.min(
            this.#now() + REFRESH_RETRY_BACKOFF_MS,
            current.value.expiresAt,
          );
          this.#onRefreshDeferred?.();
          return current.value;
        }
        this.#entries.delete(key);
        throw error;
      })
      .finally(() => {
        if (current.pending === pending) current.pending = undefined;
      });
    current.pending = pending;
    return pending;
  }

  invalidate(scope: ProjectAccessTokenScope): void {
    this.#entries.delete(scopeKey(scope));
  }

  clear(): void {
    this.#entries.clear();
  }
}

/** Used only for comparison when rejecting a certain PAT generation, not as an account identity, and not passed to the model upstream. */
export async function projectAccessTokenFingerprint(token: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function scopeKey(scope: ProjectAccessTokenScope): string {
  return JSON.stringify([
    scope.origin,
    scope.family,
    scope.accountId,
    scope.organizationId,
    scope.projectId,
    scope.apiKeyId,
    scope.usageScene,
    scope.loginGeneration,
  ]);
}
