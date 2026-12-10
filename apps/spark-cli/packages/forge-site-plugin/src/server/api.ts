import type { SitesFailureReason, SitesResult } from "../contract.ts";

/**
 * The identity result the host attaches to every message sent to the stdio official MCP; the key matches that of `@spark/shared`
 * OFFICIAL_MCP_AUTH_META_KEY (a cross-process protocol constant, compared in a unit test). The main entry of shared is not imported here,
 * so that all of shared is not bundled into server.mjs.
 */
export const OFFICIAL_MCP_AUTH_META_KEY = "com.forge/official-mcp-auth";

const AUTH_REASONS = new Set<SitesFailureReason>([
  "official_auth_unavailable",
  "official_auth_plan_required",
  "official_mcp_origin_untrusted",
]);

type AuthResult =
  | { ok: true; headers: Record<string, string> }
  | { ok: false; reason: SitesFailureReason };

/** Reads the identity header; if missing or malformed it is treated as "official auth unavailable", and no anonymous request is made. */
export function readOfficialAuth(meta: unknown): AuthResult {
  const value = isRecord(meta) ? meta[OFFICIAL_MCP_AUTH_META_KEY] : undefined;
  if (!isRecord(value))
    return { ok: false, reason: "official_auth_unavailable" };
  if (value.ok === true && isRecord(value.headers)) {
    const headers: Record<string, string> = {};
    for (const [name, header] of Object.entries(value.headers))
      if (typeof header === "string") headers[name] = header;
    if (Object.keys(headers).length) return { ok: true, headers };
  }
  const reason = value.reason as SitesFailureReason;
  return {
    ok: false,
    reason: AUTH_REASONS.has(reason) ? reason : "official_auth_unavailable",
  };
}

export interface SitesApiOptions {
  /** The forge-server origin, same rule as the host uses when resolving the official MCP target. */
  origin: string;
  /** X-Forge-App-Version required by the control plane; missing returns 3001, too old returns 3609. */
  appVersion: string;
  fetch: typeof globalThis.fetch;
  timeoutMs: number;
}

export type SitesApi = (
  authMeta: unknown,
  method: "GET" | "PATCH" | "DELETE",
  path: string,
  body?: Record<string, unknown>,
) => Promise<SitesResult>;

/**
 * Fetch the identity header fresh on every request; do not cache, persist or log it. 401 is not retried: the host's next message carries the refreshed header.
 * redirect is set to manual, and 3xx is treated as a bad response, so the identity header is not carried to another origin.
 */
export function createSitesApi(options: SitesApiOptions): SitesApi {
  return async (authMeta, method, path, body) => {
    const auth = readOfficialAuth(authMeta);
    if (!auth.ok) return { error: { reason: auth.reason } };
    let response: Response;
    try {
      response = await options.fetch(options.origin + path, {
        method,
        headers: {
          ...auth.headers,
          Accept: "application/json",
          "X-Forge-App-Version": options.appVersion,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch {
      return { error: { reason: "network" } };
    }
    if (response.status === 401)
      return { error: { reason: "unauthenticated" } };
    let envelope: unknown;
    try {
      envelope = await response.json();
    } catch {
      return { error: { reason: "bad_response" } };
    }
    if (!isRecord(envelope) || typeof envelope.code !== "number")
      return { error: { reason: "bad_response" } };
    const logid =
      typeof envelope.logid === "string" && envelope.logid
        ? envelope.logid
        : undefined;
    if (envelope.code !== 0)
      return { error: { code: envelope.code, ...(logid ? { logid } : {}) } };
    // deleteSite omits data on success; unify it to null, so JSON serialization does not drop the data key and the page fails to recognize success.
    return { data: envelope.data ?? null };
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
