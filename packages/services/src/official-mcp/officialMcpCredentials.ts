/*
 * Credential resolution and identity header construction for the Spark official Server MCP.
 *
 * This file is **logically equivalent to but fully independent of** Off-Peak's offPeakRuntimeModel.ts:
 * it reuses none of its functions and changes none of its behavior. The reason is that the plan thresholds, Team support scope and credential channel expectations of the two will evolve independently,
 * and a shared helper would turn any adjustment on either side into a change that needs impact assessment on both.
 *
 * Three intentional differences from Off-Peak:
 *   1. Explicitly produces Bigmodel-Target-Type (the Off-Peak side currently has no producer);
 *   2. There is no mock credential branch at all (the official MCP has no mock gateway, and tests replace the source by dependency injection);
 *   3. Failure reasons use the official_* classification, and do not reuse Off-Peak's reason strings.
 *
 * Credential channel: Coding Plan credentials go through `X-Bigmodel-Authorization` + the MaaS login JWT,
 * and `X-Coding-Plan-Api-Key` is no longer sent. The server marks the API key channel as 'legacy-client compatibility only', and sending both headers at the same
 * time is harmful -- the JWT wins the quota query, but the ownership check of the API key still runs, and one expired key can make the whole
 * request 403. Off-Peak still goes through the API key channel, which is yet another reason for 'logically equivalent but fully independent' above.
 */
import {
  OFFICIAL_MCP_AUTH_HEADER_NAMES,
  sparkProviderAccountAccessSchema,
  type OfficialAuthConsumerKind,
  type OfficialMcpAuthFailureReason,
  type SparkAccountAccess,
  type SparkProviderAccountAccess,
} from "@spark/shared";
import {
  isSameOAuthAccountMaterial,
  type OAuthAccountMaterial,
  type OAuthIdentityMaterial,
} from "#src/oauth/repo/oauthCredentialRepo.js";
import type { ModelSelectionView } from "@spark/provider";
import { createServiceLogger } from "#src/logger/serviceLogger.js";

const log = createServiceLogger("official-mcp");

/**
 * Computes the JWT's remaining validity (seconds) for logs only. **It takes no part in any control flow**, and returns undefined on a parse failure.
 *
 * Reason for existing: the MaaS JWT has no refresh chain, and after expiry the server's behavior is an upstream 401 on queryCodingPlan,
 * while the client receives wording such as 'Coding Plan required' -- the real cause does not match the hint. With this number,
 * a 'mysterious 403' can be seen at a glance to be 'the token expired long ago'. Log only the number, never the token itself.
 */
function readJwtExpiresInSeconds(token: string): number | undefined {
  const payload = token.split(".")[1];
  if (!payload) return undefined;
  try {
    const normalized = payload.replaceAll("-", "+").replaceAll("_", "/");
    const decoded: unknown = JSON.parse(Buffer.from(normalized, "base64").toString("utf8"));
    if (typeof decoded !== "object" || decoded === null) return undefined;
    const exp = (decoded as { exp?: unknown }).exp;
    if (typeof exp !== "number" || !Number.isFinite(exp)) return undefined;
    return Math.round(exp - Date.now() / 1000);
  } catch {
    return undefined;
  }
}

/** The validity bucket granularity (seconds) of the credential-resolution info log; no repeated record within a bucket, see createCredentialResolvedLogKey. */
const CREDENTIAL_RESOLVED_LOG_BUCKET_SECONDS = 3600;

/**
 * The dedup key of the credential-resolution success log (exported only for unit testing, with no other consumers).
 *
 * The production log keeps the JWT validity bucket, helping tell credential expiry from plan unavailability, and does not record the raw credential.
 * The resolver only merges requests in flight and has no time cache; therefore dedupe by hourly bucket, to avoid every
 * MCP call produces an info log. It is recorded again when the credential validity crosses a bucket, enters expired, or the plan type switches.
 */
export function createCredentialResolvedLogKey(input: {
  providerFamily: "zai" | "bigmodel";
  planTargetType: string | null;
  maasJwtExpiresInSeconds: number | undefined;
}): string {
  const expires = input.maasJwtExpiresInSeconds;
  const expiryBucket =
    expires === undefined
      ? "unparsable"
      : expires <= 0
        ? "expired"
        : `t${Math.floor(expires / CREDENTIAL_RESOLVED_LOG_BUCKET_SECONDS)}`;
  return `${input.providerFamily}|${input.planTargetType ?? "none"}|${expiryBucket}`;
}

let lastCredentialResolvedLogKey: string | undefined;

export interface OfficialMcpCredentialResolveOptions {
  /**
   * Plan optional (plugin command process, technical design 5.8): when the selected connection has no valid plan, plan_required is not returned,
   * and only the Spark login identity is given, for the server to handle at the free tier. An incomplete login state (missing MaaS JWT, cross-family)
   * is still returned as unavailable, and a paying user is never downgraded to free.
   */
  planOptional?: boolean;
}

export interface OfficialMcpCredentialResolverDeps {
  accountRequestAuthService: {
    resolveAccessCurrent(access: SparkProviderAccountAccess): Promise<SparkAccountAccess | null>;
  };
  getRegistryRevision(): number | null;
  loadOAuthIdentityMaterial(): Promise<OAuthIdentityMaterial | null>;
  loadOAuthAccountMaterial(family: "zai" | "bigmodel"): Promise<OAuthAccountMaterial | null>;
  modelSelectionService: {
    getView(): Promise<ModelSelectionView>;
  };
}

export type OfficialMcpPlanScope =
  | { targetType: "PERSONAL" }
  | { targetType: "TEAM"; organizationId: string; projectId: string };

export type OfficialMcpWireScope = OfficialMcpPlanScope | null;

/** The credential snapshot after successful resolution. Lives only in host/service process memory, and may cross RPC only after redaction. */
export interface OfficialMcpCredentialSnapshot {
  jwt: string;
  /**
   * The MaaS login JWT (the raw text of `oauth:<family>:access_token`, **without a Bearer prefix**).
   * The prefix is added in buildOfficialMcpAuthHeaders, consistent with the existing convention of the reset / usage channels.
   */
  codingPlanAuthorization?: string;
  providerFamily: "zai" | "bigmodel" | "zai_cn";
  /** The product/quota ownership of the currently selected connection; null when a malformed old Team key cannot be attributed precisely. */
  planScope: OfficialMcpPlanScope | null;
  /** The identity header scope actually sent to the Server MCP; for ZAI Team it is null, consistent with Off-Peak. */
  wireScope: OfficialMcpWireScope;
}

export type OfficialMcpCredentialOutcome =
  | { ok: true; snapshot: OfficialMcpCredentialSnapshot }
  | { ok: false; reason: OfficialMcpAuthFailureReason };

type SelectedPlan = {
  providerFamily: "zai" | "bigmodel";
  providerId: string;
  planScope: OfficialMcpPlanScope | null;
  wireScope: OfficialMcpWireScope;
};

type SelectedProvider = {
  providerId: string;
  access: SparkProviderAccountAccess;
};

function fail(reason: OfficialMcpAuthFailureReason): {
  ok: false;
  reason: OfficialMcpAuthFailureReason;
} {
  return { ok: false, reason };
}

/**
 * Determine the currently enabled Coding Plan Provider from the Registry; the dynamic plan and Team scope are resolved afterwards by the account service.
 * Reading or forging the current Team scope from the static Provider Config is forbidden.
 */
function resolveSelectedProvider(
  registry: ModelSelectionView,
): { ok: true; provider: SelectedProvider } | { ok: false; reason: OfficialMcpAuthFailureReason } {
  const candidates = registry.providers.flatMap((provider) => {
    const parsed = sparkProviderAccountAccessSchema.safeParse(provider.config.access);
    return parsed.success &&
      (parsed.data.mode === "individual-coding-plan" || parsed.data.mode === "team-coding-plan")
      ? [{ providerId: provider.providerId, access: parsed.data }]
      : [];
  });
  if (candidates.length !== 1) {
    return fail("official_auth_plan_required");
  }
  return { ok: true, provider: candidates[0]! };
}

function resolveSelectedPlan(
  selectedProvider: SelectedProvider,
  access: SparkAccountAccess | null,
): { ok: true; plan: SelectedPlan } | { ok: false; reason: OfficialMcpAuthFailureReason } {
  if (
    !access ||
    access.family !== selectedProvider.access.accountType ||
    (selectedProvider.access.mode === "team-coding-plan"
      ? access.planKind !== "team-coding-plan"
      : access.planKind !== "individual-coding-plan")
  ) {
    return fail("official_auth_plan_required");
  }
  const { providerId } = selectedProvider;
  const providerFamily = access.family;
  if (access.planKind === "team-coding-plan") {
    const teamScope: OfficialMcpPlanScope = {
      organizationId: access.organizationId,
      projectId: access.projectId,
      targetType: "TEAM",
    };
    return {
      ok: true,
      plan: {
        providerFamily,
        providerId,
        planScope: teamScope,
        wireScope: providerFamily === "bigmodel" ? teamScope : null,
      },
    };
  }
  return {
    ok: true,
    plan: {
      providerFamily,
      providerId,
      planScope: { targetType: "PERSONAL" },
      wireScope: { targetType: "PERSONAL" },
    },
  };
}

/** A non-secret selection fingerprint, compared before and after resolution, to prevent splicing two generations of credentials from before and after a switch into one request. */
function createSelectionFingerprint(registry: ModelSelectionView): string {
  return JSON.stringify({ revision: registry.revision, providers: registry.providers });
}

type OfficialMcpIdentitySnapshot = {
  activeProvider: "zai" | "bigmodel" | "zai_cn";
  userId: string;
  sessionRevision: string | null;
  jwt: string;
  registry: ModelSelectionView;
  selectionFingerprint: string;
  registryRevision: number | null;
};

async function readIdentitySnapshot(
  deps: OfficialMcpCredentialResolverDeps,
): Promise<
  | { ok: true; snapshot: OfficialMcpIdentitySnapshot }
  | { ok: false; reason: OfficialMcpAuthFailureReason }
> {
  const registryRevision = deps.getRegistryRevision();
  const registry = await deps.modelSelectionService.getView();
  const identity = await deps.loadOAuthIdentityMaterial();
  // The plan Registry may have switched while reading the identity; after the synchronous version check there is no more await.
  if (deps.getRegistryRevision() !== registryRevision) return fail("official_auth_unavailable");
  if (!identity) return fail("official_auth_unavailable");
  const activeProvider =
    identity.loginProvider === "zai"
      ? "zai"
      : identity.loginProvider === "bigmodel"
        ? "bigmodel"
        : identity.loginProvider === "zai_cn"
          ? "zai_cn"
          : null;
  if (!activeProvider) return fail("official_auth_unavailable");
  return {
    ok: true,
    snapshot: {
      activeProvider,
      userId: identity.forgeUserId,
      sessionRevision: identity.sessionRevision,
      jwt: identity.forgeJwtToken,
      registry,
      registryRevision,
      selectionFingerprint: createSelectionFingerprint(registry),
    },
  };
}

function isSameIdentitySnapshot(
  before: OfficialMcpIdentitySnapshot,
  after: OfficialMcpIdentitySnapshot,
): boolean {
  return (
    before.activeProvider === after.activeProvider &&
    before.userId === after.userId &&
    before.sessionRevision === after.sessionRevision &&
    before.jwt === after.jwt &&
    before.registryRevision === after.registryRevision &&
    before.selectionFingerprint === after.selectionFingerprint
  );
}

function identityOnlyOutcome(identity: OfficialMcpIdentitySnapshot): OfficialMcpCredentialOutcome {
  log.debug("official mcp identity-only credentials resolved", {
    providerFamily: identity.activeProvider,
    reason: "official_auth_plan_required",
  });
  return {
    ok: true,
    snapshot: {
      jwt: identity.jwt,
      planScope: null,
      providerFamily: identity.activeProvider,
      wireScope: null,
    },
  };
}

/**
 * Resolve the official MCP credentials of the currently selected connection.
 *
 * Race protection: the Registry, dynamic Account Access, the active provider, the spark JWT and the MaaS JWT
 * may all change during resolution. The login channel does not decide the plan family; the primary identity and the associated material must match the same
 * user ID, revision and business JWT. Compare the selection and associated material again before and after resolution, and return unavailable if still unstable after two rounds.
 */
export async function resolveOfficialMcpCredentials(
  deps: OfficialMcpCredentialResolverDeps,
  options: OfficialMcpCredentialResolveOptions = {},
): Promise<OfficialMcpCredentialOutcome> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const identity = await readIdentitySnapshot(deps);
    if (!identity.ok) {
      if (attempt === 0) continue;
      return identity;
    }
    const selectedProvider = resolveSelectedProvider(identity.snapshot.registry);
    if (!selectedProvider.ok) {
      const latestIdentity = await readIdentitySnapshot(deps);
      if (
        !latestIdentity.ok ||
        !isSameIdentitySnapshot(identity.snapshot, latestIdentity.snapshot)
      ) {
        continue;
      }
      return identityOnlyOutcome(identity.snapshot);
    }
    const accountAccess = await deps.accountRequestAuthService.resolveAccessCurrent(
      selectedProvider.provider.access,
    );
    const selected = resolveSelectedPlan(selectedProvider.provider, accountAccess);
    if (!selected.ok) {
      if (!options.planOptional || selected.reason !== "official_auth_plan_required") {
        return selected;
      }
      // Plan optional: the selected Coding Plan connection currently has no valid plan (expired, type mismatch), handled as login identity only.
      // As with 'no plan selected' above, first confirm the identity did not change during resolution.
      const latestIdentity = await readIdentitySnapshot(deps);
      if (
        !latestIdentity.ok ||
        !isSameIdentitySnapshot(identity.snapshot, latestIdentity.snapshot)
      ) {
        continue;
      }
      return identityOnlyOutcome(identity.snapshot);
    }

    const material = await deps.loadOAuthAccountMaterial(selected.plan.providerFamily);
    // The login channel and the plan family may differ; only the same associated material bound to the primary identity can be accepted.
    if (
      !material ||
      material.loginProvider !== identity.snapshot.activeProvider ||
      material.forgeUserId !== identity.snapshot.userId ||
      material.sessionRevision !== identity.snapshot.sessionRevision ||
      material.forgeJwtToken !== identity.snapshot.jwt
    )
      continue;
    const codingPlanAuthorization = material.accessToken.trim();
    if (!codingPlanAuthorization) return fail("official_auth_unavailable");
    const latestAccountAccess = await deps.accountRequestAuthService.resolveAccessCurrent(
      selectedProvider.provider.access,
    );
    const latestMaterial = await deps.loadOAuthAccountMaterial(selected.plan.providerFamily);
    // Read the primary identity and the Registry again at the last IO, and the earlier plan headers must not be assembled after an account switch.
    const latestIdentity = await readIdentitySnapshot(deps);
    if (
      !latestIdentity.ok ||
      !isSameIdentitySnapshot(identity.snapshot, latestIdentity.snapshot) ||
      JSON.stringify(accountAccess) !== JSON.stringify(latestAccountAccess) ||
      !isSameOAuthAccountMaterial(material, latestMaterial)
    )
      continue;

    // The provider entry serves only as the threshold for 'that Coding Plan connection really exists'. The business key itself is no longer a credential
    // (switched to the MaaS JWT channel), so it is no longer required to have a value -- otherwise the transient moment when the business key is refreshing
    // would judge a call that could have succeeded as 'no plan'. A real 'no plan' is blocked by the two thresholds above:
    // API Key mode and a selected Start Plan connection, neither of which depends on the business key.
    const provider = identity.snapshot.registry.providers.find(
      (candidate) => candidate.providerId === selected.plan.providerId,
    );
    if (!provider) return fail("official_auth_plan_required");

    // info rather than debug: debug is not written to disk in production builds, while the MaaS JWT's remaining validity is a key troubleshooting clue
    // (see the note on createCredentialResolvedLogKey). Log only the remaining seconds, never the token itself.
    // Record only when the dedup key crosses a bucket, to avoid the log volume being the same order of magnitude as the official MCP request count.
    const maasJwtExpiresInSeconds = readJwtExpiresInSeconds(codingPlanAuthorization);
    const logKey = createCredentialResolvedLogKey({
      providerFamily: selected.plan.providerFamily,
      planTargetType: selected.plan.planScope?.targetType ?? null,
      maasJwtExpiresInSeconds,
    });
    if (logKey !== lastCredentialResolvedLogKey) {
      lastCredentialResolvedLogKey = logKey;
      log.info("official mcp credentials resolved", {
        maasJwtExpiresInSeconds,
        providerFamily: selected.plan.providerFamily,
        planTargetType: selected.plan.planScope?.targetType ?? null,
        wireTargetType: selected.plan.wireScope?.targetType ?? null,
      });
    }

    return {
      ok: true,
      snapshot: {
        codingPlanAuthorization,
        jwt: identity.snapshot.jwt,
        planScope: selected.plan.planScope,
        providerFamily: selected.plan.providerFamily,
        wireScope: selected.plan.wireScope,
      },
    };
  }

  return fail("official_auth_unavailable");
}

/**
 * Build this request's identity headers from the credential snapshot.
 * Team identity pair atomicity: if either organization/project is missing, neither is sent.
 */
export function buildOfficialMcpAuthHeaders(
  snapshot: OfficialMcpCredentialSnapshot,
): Record<string, string> {
  const headers: Record<string, string> = {
    [OFFICIAL_MCP_AUTH_HEADER_NAMES.authorization]: `Bearer ${snapshot.jwt}`,
  };
  if (snapshot.codingPlanAuthorization) {
    // The server does CutPrefix("Bearer ") and also accepts a bare token; here the Bearer form is sent per the MCP interface document.
    headers[OFFICIAL_MCP_AUTH_HEADER_NAMES.codingPlanAuthorization] =
      `Bearer ${snapshot.codingPlanAuthorization}`;
  }
  const scope = snapshot.wireScope;
  if (scope) {
    headers[OFFICIAL_MCP_AUTH_HEADER_NAMES.targetType] = scope.targetType;
    if (scope.targetType === "TEAM") {
      headers[OFFICIAL_MCP_AUTH_HEADER_NAMES.organization] = scope.organizationId;
      headers[OFFICIAL_MCP_AUTH_HEADER_NAMES.project] = scope.projectId;
    }
  }
  return headers;
}

/** The request context passed through by the host handler; takes no part in credential selection. */
export interface OfficialMcpAuthHeadersRequestContext {
  consumer: OfficialAuthConsumerKind;
  mcpKey: string;
  pluginId: string;
  targetOrigin: string;
  workspace: { workspaceIdentity?: string; workspaceKey: string; workspacePath: string };
}

export type OfficialMcpAuthHeadersOutcome =
  | { ok: true; headers: Record<string, string> }
  | { ok: false; reason: OfficialMcpAuthFailureReason };

/**
 * Identity header resolution entry, with in-flight dedup.
 *
 * Merges only **concurrent** requests: when a resolution is already in flight a later caller reuses the same Promise; it is discarded right after settle,
 * and the next request resolves completely again. No time-dimension cache is used, so there is no window of 'reading an old credential that has been replaced'.
 * The scope is host-global -- credentials are global state, and bucketing by plugin/mcpKey/workspace would only weaken dedup and add no isolation.
 */
export function createOfficialMcpAuthHeadersResolver(deps: OfficialMcpCredentialResolverDeps): {
  resolveHeaders(
    request?: OfficialMcpAuthHeadersRequestContext,
  ): Promise<OfficialMcpAuthHeadersOutcome>;
} {
  // The resolution results of the two consumers differ (plan optional or not), so in-flight requests are merged separately by mode.
  const pending = new Map<
    "plan-required" | "plan-optional",
    Promise<OfficialMcpAuthHeadersOutcome>
  >();

  return {
    // request is used only to choose the resolution mode (the host handler has already completed trust validation before this, see sparkAgentService);
    // credentials are host-global state, and are **not** bucketed by plugin/mcpKey/workspace -- bucketing would only weaken in-flight
    // dedup and add no isolation.
    resolveHeaders(request?: OfficialMcpAuthHeadersRequestContext) {
      const mode = request?.consumer === "plugin-command" ? "plan-optional" : "plan-required";
      const existing = pending.get(mode);
      if (existing) return existing;
      const inFlight = (async (): Promise<OfficialMcpAuthHeadersOutcome> => {
        // Decision 14: identity headers go to official MCP only after he consents.
        if (process.env.SPARK_OFFICIAL_MCP_CONSENT !== "1") {
          return { ok: false, reason: "official_auth_unavailable" };
        }
        const outcome = await resolveOfficialMcpCredentials(deps, {
          planOptional: mode === "plan-optional",
        });
        if (!outcome.ok) return { ok: false, reason: outcome.reason };
        return { ok: true, headers: buildOfficialMcpAuthHeaders(outcome.snapshot) };
      })();
      pending.set(mode, inFlight);
      // Use the two-handler then rather than finally: finally derives a promise that rejects as well,
      // and the caller awaits only inFlight, so that derived promise, unhandled by anyone, would become an unhandled rejection.
      // A resolution throw must also clear the slot, otherwise later requests would reuse the failed Promise forever.
      const clear = (): void => {
        if (pending.get(mode) === inFlight) pending.delete(mode);
      };
      inFlight.then(clear, clear);
      return inFlight;
    },
  };
}
