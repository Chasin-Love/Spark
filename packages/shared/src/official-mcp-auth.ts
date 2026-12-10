/* Shared constants and types for Spark official Server MCP authentication.
   They are placed in shared because the header set has two consumers in different packages:
   - the `packages/services` side produces the identity headers;
   - the `apps/spark-cli/packages/adapters` side (Plugin parser + MCP adapter) intercepts the reserved headers.
   The two sides must share one source, otherwise when a new identity header is added the blacklist would miss it, leaving a gap where a static header overrides the credential. */

/** The only legal value of `auth.type` in `.mcp.json`; case-sensitive, aliases are not accepted. */
export const SPARK_OFFICIAL_MCP_AUTH_TYPE = "forge_official" as const;

/** The only legal provider in the first phase. A short-lived Token added later should add a new provider value, and not change the semantics of this one. */
export const SPARK_OFFICIAL_MCP_AUTH_PROVIDER_JWT_TOKEN = "jwt_token" as const;

/**
 * The official MCP uses two independent sets of credentials: the user identity and the plan identity.
 * codingPlanAuthorization must carry the MaaS login JWT; the Coding Plan business API key cannot
 * be used instead. The server checks its association with the current user by the customer_id in the JWT.
 */
export const OFFICIAL_MCP_AUTH_HEADER_NAMES = {
  authorization: "Authorization",
  codingPlanAuthorization: "X-Bigmodel-Authorization",
  targetType: "Bigmodel-Target-Type",
  organization: "Bigmodel-Organization",
  project: "Bigmodel-Project",
} as const;

/**
 * The key used on `params._meta` of all outbound requests and notifications for the identity headers of a stdio official MCP.
 *
 * This is a **cross-language protocol constant** with the plugin process: the Plugin side (such as a plugin's Python server)
 * reads it by the same string. Renaming it breaks all published plugins, equivalent to a protocol breaking change.
 * The namespace prefix continues to use `com.forge/`, consistent with the existing `com.forge/request-context`.
 */
export const OFFICIAL_MCP_AUTH_META_KEY = "com.forge/official-mcp-auth" as const;

/**
 * The reserved headers forbidden in static Plugin `headers` (lowercase, compared case-insensitively).
 *
 * Identity header part: to keep a Plugin static config from forging or overriding the credential.
 * Protocol header part (mcp-session-id / mcp-protocol-version): when the SDK assembles request headers,
 * `requestInit.headers` has higher priority than the protocol headers and a static config could override the session id, so they are forbidden as well.
 *
 * `x-coding-plan-api-key` is no longer sent by the client (switched to the MaaS JWT channel), but **must stay in
 * the blacklist**: that server-side channel is still valid (`credential := cmp.Or(Authorization, APIKey)`),
 * and opening it up would amount to allowing a Plugin to bring its own Coding Plan credential via a static header to impersonate it against the official endpoint.
 * It is listed explicitly here rather than derived from the header name table, precisely because the table no longer has it.
 */
export const OFFICIAL_MCP_RESERVED_HEADER_NAMES: readonly string[] = [
  ...Object.values(OFFICIAL_MCP_AUTH_HEADER_NAMES).map((name) => name.toLowerCase()),
  "x-coding-plan-api-key",
  "mcp-session-id",
  "mcp-protocol-version",
];

const RESERVED_HEADER_SET = new Set(OFFICIAL_MCP_RESERVED_HEADER_NAMES);

/** Judge case-insensitively whether it is a reserved header. */
export function isOfficialMcpReservedHeaderName(name: string): boolean {
  return RESERVED_HEADER_SET.has(name.trim().toLowerCase());
}

/** Return the reserved headers hit in a static header record (lowercase, deduplicated and stably sorted), an empty array when none hit. */
export function findOfficialMcpReservedHeaders(
  headers: Record<string, string> | undefined,
): string[] {
  if (!headers) return [];
  const hits = new Set<string>();
  for (const name of Object.keys(headers)) {
    const normalized = name.trim().toLowerCase();
    if (RESERVED_HEADER_SET.has(normalized)) hits.add(normalized);
  }
  return [...hits].sort();
}

/** The values of the server `Bigmodel-Target-Type` (aligned with forge-server's CodingPlanTargetType). */
export type OfficialMcpTargetType = "PERSONAL" | "TEAM";

/**
 * Failure categories at the port/protocol layer (the two kinds of 'send no request at all').
 * Network-layer failures (401/403/3xx) are classified by the MCP adapter itself after receiving the response, and do not go through this enum.
 */
export const OFFICIAL_MCP_AUTH_FAILURE_REASONS = [
  "official_auth_unavailable",
  "official_auth_plan_required",
] as const;

export type OfficialMcpAuthFailureReason = (typeof OFFICIAL_MCP_AUTH_FAILURE_REASONS)[number];

export const OFFICIAL_MCP_AUTH_PORT_FAILURE_REASONS = [
  ...OFFICIAL_MCP_AUTH_FAILURE_REASONS,
  "official_mcp_origin_untrusted",
] as const;

export type OfficialMcpAuthPortFailureReason =
  (typeof OFFICIAL_MCP_AUTH_PORT_FAILURE_REASONS)[number];

/**
 * The consumer type of the identity headers. `mcp-server` is the official MCP (the default, and old agents do not carry this field);
 * `plugin-command` is the command process of an official plugin, accessing forge-server through an agent-side proxy endpoint (technical design 5.8).
 */
export const OFFICIAL_AUTH_CONSUMER_KINDS = ["mcp-server", "plugin-command"] as const;

export type OfficialAuthConsumerKind = (typeof OFFICIAL_AUTH_CONSUMER_KINDS)[number];

/** The complete failure classification on the MCP adapter side, including network-layer results. Used only for record status and logs. */
export type OfficialMcpAuthFailureKind =
  | OfficialMcpAuthFailureReason
  | "official_mcp_origin_untrusted"
  | "official_auth_rejected"
  | "official_auth_forbidden"
  | "official_auth_redirect_blocked";

// -- Official MCP trust judgment --
// It is placed in shared rather than the CLI bootstrap because there are two consumers in packages that cannot see each other:
//   - apps/spark-cli/packages/adapters: local validation before the request is sent;
//   - packages/services (host): the second validation at the identity authority boundary (depends only on @spark/shared,
//     and cannot import CLI-side packages).
// A single source is a hard requirement: a forked judgment in two places would let one side allow and the other reject.

/**
 * Normalize origin: must be https, with no username/password, and the URL itself must be in origin form.
 * URLs carrying credentials are rejected because the origin of `https://user:pass@a.example` is `https://a.example`,
 * and comparing only the origin would let it pass.
 */
function normalizeHttpsOrigin(candidate: string): string | undefined {
  try {
    const url = new URL(candidate);
    if (url.username !== "" || url.password !== "") return undefined;
    return url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

function normalizeLoopbackOrigin(candidate: string): string | undefined {
  try {
    const url = new URL(candidate);
    if (url.username !== "" || url.password !== "") return undefined;
    const loopback =
      url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
    return url.protocol === "http:" && loopback ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

export const OFFICIAL_MCP_DEV_TRUSTED_ORIGINS_ENV = "SPARK_OFFICIAL_MCP_DEV_TRUSTED_ORIGINS";

/** The real workspace identity injected by the Host at spawn; used only for isolation/audit, not for file execution. */
export const SPARK_WORKSPACE_IDENTITY_ENV = "SPARK_WORKSPACE_IDENTITY";

/** The safe log summary of the identity headers: contains only header names, Team pairing and TargetType, and no values. */
export function summarizeOfficialMcpIdentityHeaders(
  headers: Record<string, string>,
): Record<string, unknown> {
  const lower = new Map(
    Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
  );
  const organization = lower.has("bigmodel-organization");
  const project = lower.has("bigmodel-project");
  return {
    identityHeaderNames: [...lower.keys()].sort(),
    identityOrganizationPresent: organization,
    identityProjectPresent: project,
    identityTeamPaired: organization === project,
    ...(lower.get("bigmodel-target-type")
      ? { identityTargetType: lower.get("bigmodel-target-type") }
      : {}),
  };
}

export interface OfficialMcpTrustResult {
  trusted: boolean;
  /** The readable reason at rejection, used only for logs, not for flow branching. */
  detail: "ok" | "invalid_input" | "origin_mismatch" | "forge_origin_unresolved";
}

export interface IsOfficialMcpOriginTrustedInput {
  /** The raw value of the local self-test switch (usually from env), which only opens up http loopback. */
  devTrustedOriginsRaw?: string | undefined;
  origin: string;
  /**
   * The id of the plugin that declares this MCP. **Does not take part in the trust judgment**, and is only used as an ownership
   * identifier for logs and credential resolution. It is kept in the input so that logs can answer 'which plugin is asking for credentials'.
   */
  pluginId: string;
  /** The current Spark API origin, resolved by the caller by its own convention and passed in. */
  forgeApiOrigin: string | undefined;
}

/**
 * Validate the credential target of the official MCP: requires the HTTPS origin to equal the runtime Spark API origin,
 * and the URL to carry no username/password. A dev config allows only explicitly listed HTTP loopback origins.
 *
 * pluginId is for ownership and logs, and is not an authorization filter; any loaded plugin may request official authentication.
 * Destination validation cannot replace per-endpoint user permission, plan and quota checks, nor does it provide per-plugin authorization confirmation.
 * A plugin that uses stdio authentication holds the credential, and should be managed as trusted executable code.
 */
export function isOfficialMcpOriginTrusted(
  input: IsOfficialMcpOriginTrustedInput,
): OfficialMcpTrustResult {
  const origin = input.origin.trim();
  if (!origin) {
    return { detail: "invalid_input", trusted: false };
  }

  // The local self-test switch: accepts only http loopback, so it cannot direct credentials to a remote host.
  // It must first be confirmed that **the target origin itself is loopback**: otherwise both sides' normalize give undefined,
  // and `undefined === undefined` would let the switch open up any origin (including https remote sites).
  const loopbackOrigin = normalizeLoopbackOrigin(origin);
  if (loopbackOrigin) {
    for (const candidate of parseDevTrustedOrigins(input.devTrustedOriginsRaw)) {
      if (normalizeLoopbackOrigin(candidate) === loopbackOrigin) {
        return { detail: "ok", trusted: true };
      }
    }
  }

  const expected = input.forgeApiOrigin ? normalizeHttpsOrigin(input.forgeApiOrigin) : undefined;
  if (!expected) return { detail: "forge_origin_unresolved", trusted: false };
  if (normalizeHttpsOrigin(origin) !== expected) {
    return { detail: "origin_mismatch", trusted: false };
  }
  return { detail: "ok", trusted: true };
}

/**
 * The local self-test switch, whose value is comma-separated loopback origins, for example `http://127.0.0.1:3999`.
 * Takes effect only for http loopback: the worst case is sending one's own JWT to a local process, and any local program could already
 * read the same credential, so it is no expansion of the trust surface. When unset, behavior is exactly the same as if the switch were not implemented.
 */
function parseDevTrustedOrigins(raw: string | undefined): string[] {
  const value = raw?.trim();
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * The trust judge. Keeps the `isTrusted` DI shape unchanged, so the adapter and the host can share the same implementation.
 * It is async so the host can resolve the origin with settings overrides (the same convention as idle-time tasks), to avoid the
 * split of 'idle-time tasks can connect but the official MCP cannot'.
 */
export interface OfficialMcpTrustedOriginRegistry {
  isTrusted(input: {
    mcpKey: string;
    origin: string;
    pluginId: string;
  }): Promise<OfficialMcpTrustResult>;
}

export interface CreateOfficialMcpTrustedOriginRegistryOptions {
  /** The raw value of the local self-test switch (comma-separated loopback origins), usually from env. */
  devTrustedOriginsRaw?: string | undefined;
  /** The resolver of the current Spark API origin; both sides must use an equivalent convention, otherwise one side allows and the other rejects. */
  resolveSparkApiOrigin: () => string | undefined | Promise<string | undefined>;
}

export function createOfficialMcpTrustedOriginRegistry(
  options: CreateOfficialMcpTrustedOriginRegistryOptions,
): OfficialMcpTrustedOriginRegistry {
  return {
    async isTrusted({ origin, pluginId }) {
      let forgeApiOrigin: string | undefined;
      try {
        forgeApiOrigin = await options.resolveSparkApiOrigin();
      } catch {
        // A resolution failure is treated as untrusted, and never allowed just because the origin could not be obtained.
        return { detail: "forge_origin_unresolved", trusted: false };
      }
      return isOfficialMcpOriginTrusted({
        devTrustedOriginsRaw: options.devTrustedOriginsRaw,
        origin,
        pluginId,
        forgeApiOrigin,
      });
    },
  };
}
