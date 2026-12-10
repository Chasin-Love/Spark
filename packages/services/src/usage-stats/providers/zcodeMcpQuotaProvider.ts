/* Reads the call quota of Spark's official Server MCP (`GET /api/v1/mcp/usage`).
 *
 * A single file holds all details of this endpoint: path, envelope parsing, total quota mapping. **Authentication is not implemented here**:
 * the identity headers must be the same 5 headers as the server MCP endpoint, and the only producer is
 * `official-mcp/officialMcpCredentials.ts` buildOfficialMcpAuthHeaders.
 * This file accepts only an injected credential resolver, and never assembles, adds or re-prefixes headers itself, otherwise it would diverge from the server-side
 * WithCodingPlan read definition.
 */
import { z } from "zod";
import {
  MCP_USAGE_QUOTA_LIMIT_TYPE,
  buildRuntimeSparkApiUrl,
  type ApiClient,
  type UsageMcpQuotaScope,
  type UsageMcpQuotaSnapshot,
  type UsageQuotaLimit,
} from "@spark/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import {
  buildOfficialMcpAuthHeaders,
  type OfficialMcpCredentialOutcome,
} from "#src/official-mcp/officialMcpCredentials.js";

const MCP_USAGE_PATH = "/api/v1/mcp/usage";
const REQUEST_TIMEOUT_MS = 15_000;
const log = createServiceLogger("usage-stats");

/**
 * The injected source of official MCP credentials.
 *
 * What is injected is the **credential resolution**, not resolveHeaders of createOfficialMcpAuthHeadersResolver:
 * the ownership check needs snapshot.providerFamily, while the identity headers carry no family information (only target-type /
 * organization / project). The identity headers are still built by the shared buildOfficialMcpAuthHeaders, keeping a single source.
 */
export interface OfficialMcpCredentialSource {
  resolve(): Promise<OfficialMcpCredentialOutcome>;
}

const mcpUsageTotalSchema = z.object({
  used: z.number().finite(),
  limit: z.number().finite(),
  remaining: z.number().finite(),
});

const mcpUsageDataSchema = z.object({
  server_time: z.number().finite(),
  next_refresh_at: z.number().finite().optional(),
  level: z.string().optional(),
  /**
   * The total quota summarized by the server.
   *
   * Deliberately optional rather than required: if required, a missing field would fall into the generic "structure not as expected" warning, mixed up with "everything is broken".
   * A separate branch can log "response is missing total_usage", so it is recognizable at a glance when the endpoint changes again; the origin of this line is exactly
   * the last outage: the server changed the return from a `buckets` array to total_usage, the client schema validation failed,
   * and since mcpQuota is an optional data surface (failure silently degrades), the quota bar vanished without a trace.
   */
  total_usage: mcpUsageTotalSchema.optional(),
});

const mcpUsageEnvelopeSchema = z.object({
  code: z.number(),
  msg: z.string().optional(),
  data: mcpUsageDataSchema.optional().nullable(),
});

/** The connection ownership of this entitlement query, to compare against the credential ownership. */
export interface McpQuotaRequestScope {
  providerFamily: "zai" | "bigmodel";
  organizationId?: string | null;
  projectId?: string | null;
}

/**
 * Whether the credential ownership matches this entitlement query.
 *
 * The credential comes from the connection currently selected in settings, while entitlement is queried separately per panel provider tab.
 * For a user holding both Z.ai and BigModel Coding Plans (or personal + Team), without this comparison
 * they would see MCP quota that does not belong to it under the other tab.
 */
export function matchesMcpQuotaScope(
  scope: UsageMcpQuotaScope,
  request: McpQuotaRequestScope,
): boolean {
  if (scope.providerFamily !== request.providerFamily) {
    return false;
  }
  const requestOrganizationId = request.organizationId?.trim() ?? "";
  const requestProjectId = request.projectId?.trim() ?? "";
  const requestIsTeam = Boolean(requestOrganizationId && requestProjectId);
  if (!requestIsTeam) {
    return scope.targetType === "PERSONAL";
  }
  if (scope.targetType !== "TEAM") return false;
  return (
    (scope.organizationId?.trim() ?? "") === requestOrganizationId &&
    (scope.projectId?.trim() ?? "") === requestProjectId
  );
}

/**
 * Maps the total quota summarized by the server into one equivalent UsageQuotaLimit, directly reusing the existing quota bar / quota card display logic.
 *
 * percentage keeps the quota endpoint semantics (the **used** ratio), and the display side uniformly inverts it into remaining.
 */
export function buildMcpQuotaAggregateLimit(params: {
  totalUsage: { used: number; limit: number; remaining: number };
  nextResetTime?: number;
}): UsageQuotaLimit | null {
  const limit = Math.max(0, params.totalUsage.limit);
  if (limit <= 0) {
    // When there is no available quota, do not render an empty 0% bar.
    return null;
  }
  // The server's remaining is already floored at 0; here the upper bound is clamped once more: abnormal data (remaining > limit) would yield a negative
  // used ratio, which after the display side's inversion would exceed 100%.
  const remaining = Math.min(Math.max(0, params.totalUsage.remaining), limit);
  const used = Math.max(0, params.totalUsage.used);

  const usedPercentage = Math.max(0, Math.min(100, 100 - (remaining / limit) * 100));
  return {
    type: MCP_USAGE_QUOTA_LIMIT_TYPE,
    currentValue: used,
    usage: used,
    remaining,
    percentage: usedPercentage,
    ...(params.nextResetTime === undefined ? {} : { nextResetTime: params.nextResetTime }),
    // usageDetails is left empty: in StatusCards that field is rendered as a model name, and the quota dimension does not suit that display path.
    usageDetails: [],
  };
}

function readScopeFromCredentialSnapshot(
  snapshot: Extract<OfficialMcpCredentialOutcome, { ok: true }>["snapshot"],
): UsageMcpQuotaScope | null {
  const scope = snapshot.planScope;
  if (!scope || (snapshot.providerFamily !== "zai" && snapshot.providerFamily !== "bigmodel"))
    return null;
  return scope.targetType === "TEAM"
    ? {
        organizationId: scope.organizationId,
        projectId: scope.projectId,
        providerFamily: snapshot.providerFamily,
        targetType: "TEAM",
      }
    : { providerFamily: snapshot.providerFamily, targetType: "PERSONAL" };
}

function readRequestId(headers: Headers): string | null {
  return headers.get("x-request-id")?.trim() || null;
}

/** Response body truncation length. A normal response is only a hundred or two bytes; truncation only guards against error pages (such as gateway HTML). */
const MAX_LOGGED_BODY_CHARS = 512;

/**
 * The response body can go into logs as is: the data of this endpoint has only server_time / next_refresh_at / level / total_usage,
 * all non-sensitive counts, **containing no credentials**. Conversely, not logging it was the direct reason this outage was slow to diagnose:
 * the server renamed a field, the client only reported "structure not as expected", and it was impossible to see what was actually received.
 */
function truncateForLog(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_LOGGED_BODY_CHARS
    ? `${trimmed.slice(0, MAX_LOGGED_BODY_CHARS)}…(${trimmed.length} chars)`
    : trimmed;
}

/**
 * Reads the MCP quota once. Optional data surface: any failure returns null and logs only a warn,
 * and never affects the success or degradation semantics of the entitlement snapshot itself.
 */
export async function fetchMcpQuotaSnapshot(params: {
  apiClient: ApiClient;
  credentialSource: OfficialMcpCredentialSource;
  env: NodeJS.ProcessEnv;
  requestScope: McpQuotaRequestScope;
}): Promise<UsageMcpQuotaSnapshot | null> {
  let outcome: OfficialMcpCredentialOutcome;
  try {
    outcome = await params.credentialSource.resolve();
  } catch (error) {
    log.warn(undefined, "Failed to read the official MCP quota credential, skipping that quota", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
  if (!outcome.ok) {
    // official_auth_plan_required (no Coding Plan / Start Plan / API Key mode) and
    // official_auth_unavailable (not signed in, missing credentials, selection-state race) both send no request.
    log.info(undefined, "The official MCP quota is unavailable, skipping the request", { reason: outcome.reason });
    return null;
  }

  const scope = readScopeFromCredentialSnapshot(outcome.snapshot);
  if (!scope) {
    log.info(undefined, "The official MCP quota has no plan scope it can be attributed to exactly, skipping the request", {
      credentialFamily: outcome.snapshot.providerFamily,
    });
    return null;
  }
  if (!matchesMcpQuotaScope(scope, params.requestScope)) {
    log.info(undefined, "The official MCP quota attribution does not match this query, skipping the request", {
      credentialFamily: scope.providerFamily,
      credentialTargetType: scope.targetType ?? null,
      requestFamily: params.requestScope.providerFamily,
      requestOrganizationId: params.requestScope.organizationId ?? null,
      requestProjectId: params.requestScope.projectId ?? null,
    });
    return null;
  }

  const url = buildRuntimeSparkApiUrl(params.env, MCP_USAGE_PATH);
  const headers = buildOfficialMcpAuthHeaders(outcome.snapshot);
  let payload: unknown;
  let requestId: string | null = null;
  let body = "";
  // Log one info each for request and response (not debug): the minimum level of production builds is Info, and logging only debug means seeing
  // nothing when something goes wrong. This endpoint is triggered by the entitlement TTL cache, at a rate of a handful per session, so it causes no log bloat.
  // Log only header **names**, never values: they hold a JWT and the Coding Plan credential.
  log.info(undefined, "Official MCP quota request", {
    credentialFamily: scope.providerFamily,
    credentialTargetType: scope.targetType ?? null,
    headerNames: Object.keys(headers).sort(),
    method: "GET",
    timeoutMs: REQUEST_TIMEOUT_MS,
    url,
  });
  const startedAt = Date.now();
  try {
    const response = await params.apiClient.request(url, {
      method: "GET",
      timeoutMs: REQUEST_TIMEOUT_MS,
      // The identity headers use the shared construction result as is: none of the 5 headers is changed, supplemented or re-prefixed.
      headers,
    });
    requestId = readRequestId(response.headers);
    const text = await response.text();
    body = truncateForLog(text);
    log.info(undefined, "Official MCP quota response", {
      body,
      durationMs: Date.now() - startedAt,
      status: response.status,
      url,
      "x-request-id": requestId,
    });
    if (!response.ok) {
      log.warn(undefined, "The official MCP quota request failed", {
        body,
        status: response.status,
        url,
        "x-request-id": requestId,
      });
      return null;
    }
    payload = JSON.parse(text) as unknown;
  } catch (error) {
    log.warn(undefined, "The official MCP quota request errored", {
      body,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
      url,
      "x-request-id": requestId,
    });
    return null;
  }

  const envelope = mcpUsageEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    // Include the response body and the zod issue path: when only "structure not as expected" is reported, it is impossible to see which field the server actually changed.
    log.warn(undefined, "The official MCP quota response structure is not as expected", {
      body,
      issues: envelope.error.issues.map(
        (issue) => `${issue.path.join(".") || "(root)"}: ${issue.code}`,
      ),
      url,
      "x-request-id": requestId,
    });
    return null;
  }
  if (envelope.data.code !== 0 || !envelope.data.data) {
    // A business failure (such as 1000 usage storage fault) only clears this quota and is not thrown upward.
    log.warn(undefined, "The official MCP quota business call failed", {
      code: envelope.data.code,
      msg: envelope.data.msg ?? null,
      "x-request-id": requestId,
    });
    return null;
  }

  const data = envelope.data.data;
  if (!data.total_usage) {
    // Logged separately from "structure not as expected": this one specifically means the endpoint renamed or moved the total quota field.
    log.warn(undefined, "The official MCP quota response is missing total_usage", {
      body,
      url,
      "x-request-id": requestId,
    });
    return null;
  }
  const aggregate = buildMcpQuotaAggregateLimit({
    totalUsage: data.total_usage,
    // The endpoint uses Unix seconds; the client's nextResetTime is milliseconds across the whole chain.
    ...(data.next_refresh_at === undefined ? {} : { nextResetTime: data.next_refresh_at * 1000 }),
  });
  if (!aggregate) {
    return null;
  }

  return {
    aggregate,
    level: data.level?.trim() || null,
    scope,
    serverTime: data.server_time * 1000,
  };
}
