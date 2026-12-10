/* eslint-disable max-lines -- Off-Peak credential resolution, the support matrix, and Request Auth share one set of contracts; splitting them makes the dual-credential/Team-identity boundary harder to track. */
/* At Host dispatch time, per-request auth material is built from the current ticket; Provider/Model static facts come from the Built-in Config. */
import {
  BUILTIN_MODEL_PROVIDER_IDS,
  resolveOffPeakProviderId,
  buildRuntimeSparkApiUrl,
  type OffPeakCodingPlanKind,
  type OffPeakCodingPlanSupport,
  type OffPeakCodingPlanUnsupportedReason,
  type SparkAccountAccess,
} from "@spark/shared";
import { isOffPeakMockEnabled, startOffPeakMockGateway } from "./offPeakMockGateway.js";
import type { ServiceLogger } from "../logger/serviceLogger.js";
import { AccountRequestCredentialUnavailableError } from "../model-provider/accountProviderRequestAuthService.js";
import type { IAccountRequestAuthService } from "../model-provider/accountRequestAuthService.js";
import {
  isSameOAuthAccountMaterial,
  type OAuthAccountMaterial,
} from "#src/oauth/repo/oauthCredentialRepo.js";
import { isOffPeakMockRequested } from "./devMockSwitch.js";

/** Only for deterministic configuration errors; the host outputs permanent by type, and branching by error text is forbidden. */
export class OffPeakPermanentDispatchError extends Error {
  readonly failureKind = "permanent" as const;

  constructor(message: string) {
    super(message);
    this.name = "OffPeakPermanentDispatchError";
  }
}

/** Typed error of dual-credential resolution failure (the UI can prompt login / configure coding plan from it). */
export class OffPeakCredentialsUnavailableError extends OffPeakPermanentDispatchError {
  constructor(readonly missing: "jwt" | "codingPlanApiKey") {
    super(
      missing === "jwt"
        ? "off-peak requires zcode login (jwt missing)"
        : "off-peak requires a coding plan provider api key",
    );
    this.name = "OffPeakCredentialsUnavailableError";
  }
}

/** The current provider family / selected connection is not in the Off-Peak support matrix. */
export class OffPeakCodingPlanUnavailableError extends OffPeakPermanentDispatchError {
  constructor(readonly reason: OffPeakCodingPlanUnsupportedReason) {
    super(`off-peak selected coding plan unavailable: ${reason}`);
    this.name = "OffPeakCodingPlanUnavailableError";
  }
}

/** Typed error to stop wasting tickets when the user's resident model or the idle plan model is missing. */
export class OffPeakModelUnavailableError extends OffPeakPermanentDispatchError {
  constructor(readonly scope: "idlePlan" | "workspaceUser") {
    super(
      scope === "idlePlan"
        ? "off-peak dispatch has no usable model (Built-in Provider models empty)"
        : "off-peak dispatch has no usable user workspace model",
    );
    this.name = "OffPeakModelUnavailableError";
  }
}

export interface OffPeakCredentialSnapshot {
  jwt: string;
  codingPlanApiKey: string;
  /** Business JWT of the same master session, only for internal callers using the dual-JWT contract. */
  codingPlanAuthorization: string;
  accountScope?: string;
  zcodeUserId?: string;
  kind: OffPeakCodingPlanKind;
  providerFamily: "zai" | "bigmodel";
  providerId: string;
  /** BigModel Team organization/project identity; allowed into request headers only when both exist. */
  organizationId?: string;
  projectId?: string;
  /** Only for in-process mock to proxy the real selected Coding Plan upstream; never crosses RPC and is never persisted. */
  providerBaseURL?: string;
}

interface OffPeakCredentialResolverDeps {
  loadOAuthAccountMaterial(family: "zai" | "bigmodel"): Promise<OAuthAccountMaterial | null>;
  getRegistryRevision(): number | null;
  accountRequestAuthService: IAccountRequestAuthService;
  resolveAccountProvider(): Promise<{
    readonly providerId: string;
    readonly access: SparkAccountAccess;
    readonly baseURL?: string;
  } | null>;
  env?: NodeJS.ProcessEnv;
}

type SelectedOffPeakCodingPlan = Pick<
  OffPeakCredentialSnapshot,
  "kind" | "providerFamily" | "providerId" | "organizationId" | "projectId"
>;

function resolveSelectedOffPeakCodingPlan(
  provider: Awaited<ReturnType<OffPeakCredentialResolverDeps["resolveAccountProvider"]>>,
): SelectedOffPeakCodingPlan {
  if (!provider) {
    throw new OffPeakCodingPlanUnavailableError("connection_unavailable");
  }
  const { access, providerId } = provider;
  if (access.planKind === "start-plan") {
    throw new OffPeakCodingPlanUnavailableError("start_plan_not_supported");
  }
  if (access.planKind === "individual-coding-plan") {
    return {
      kind: access.family === "zai" ? "zai-personal" : "bigmodel-personal",
      providerFamily: access.family,
      providerId,
    };
  }
  if (access.planKind !== "team-coding-plan") {
    throw new OffPeakCodingPlanUnavailableError("connection_unavailable");
  }
  return {
    kind: access.family === "zai" ? "zai-team" : "bigmodel-team",
    providerFamily: access.family,
    providerId,
    organizationId: access.organizationId,
    projectId: access.projectId,
  };
}

function createOffPeakSelectionFingerprint(
  provider: Awaited<ReturnType<OffPeakCredentialResolverDeps["resolveAccountProvider"]>>,
): string {
  return JSON.stringify(provider ?? null);
}

/**
 * Resolve the Off-Peak dual credentials of the current selected connection.
 *
 * Dispatch credentials must match the Coding Plan selected in the UI, avoiding ZAI/Team tasks misusing a personal BigModel key.
 * Take settings' family + selectedKey as the only selection source, then resolve dynamic credentials through the auth source
 * injected by the execution entry.
 * The Team key keeps reusing Account Request Auth's org/project resolver, and never falls back to a personal key on failure.
 */
export async function resolveOffPeakCredentials(
  deps: OffPeakCredentialResolverDeps,
  options: { allowMockCredentials?: boolean } = {},
): Promise<OffPeakCredentialSnapshot> {
  const env = deps.env ?? process.env;
  if (options.allowMockCredentials !== false && isOffPeakMockRequested(env)) {
    if (env["SPARK_OFFPEAK_MOCK_NO_PLAN"] === "1") {
      throw new OffPeakCodingPlanUnavailableError("connection_unavailable");
    }
    // The mock gateway does not validate credentials; deterministic metadata lets the UI and ticket/runtime still share the same support shape.
    return {
      jwt: "offpeak-mock-jwt",
      codingPlanApiKey: "offpeak-mock-key",
      codingPlanAuthorization: "offpeak-mock-business-jwt",
      kind: "bigmodel-personal",
      providerFamily: "bigmodel",
      providerId: BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan,
    };
  }

  // Settings may switch during account Provider resolution. When the before/after fingerprints disagree, re-read once; splicing two generations of credentials is forbidden.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const registryRevision = deps.getRegistryRevision();
    const provider = await deps.resolveAccountProvider();
    const selection = resolveSelectedOffPeakCodingPlan(provider);
    // The login channel is not the plan family; the linking material must be provided once by the master session owner.
    const account = await deps.loadOAuthAccountMaterial(selection.providerFamily);
    if (!account) throw new OffPeakCodingPlanUnavailableError("connection_unavailable");
    const jwt = account.zcodeJwtToken?.trim();
    if (!jwt || !account.accessToken.trim()) {
      throw new OffPeakCredentialsUnavailableError("jwt");
    }

    if (
      !provider ||
      provider.access.family !== selection.providerFamily ||
      (selection.kind.endsWith("-team")
        ? provider.access.planKind !== "team-coding-plan"
        : provider.access.planKind !== "individual-coding-plan")
    ) {
      throw new OffPeakCodingPlanUnavailableError("connection_unavailable");
    }
    let codingPlanApiKey = "";
    let accountScope: string | undefined;
    try {
      const auth = await deps.accountRequestAuthService.resolveCurrent({
        providerId: selection.providerId,
        modelId: resolveOffPeakProviderId(selection.providerFamily),
        accountAccess: provider.access,
        reason: "off-peak",
      });
      codingPlanApiKey = auth.apiKey?.trim() ?? "";
      accountScope = auth.accountScope;
    } catch (error) {
      if (error instanceof AccountRequestCredentialUnavailableError) {
        throw new OffPeakCredentialsUnavailableError("codingPlanApiKey");
      }
      throw error;
    }
    if (!codingPlanApiKey) {
      throw new OffPeakCredentialsUnavailableError("codingPlanApiKey");
    }
    const latestProvider = await deps.resolveAccountProvider();
    const latestAccount = await deps.loadOAuthAccountMaterial(selection.providerFamily);
    // PAT issuance and current-connection resolution are both async steps; the final sync version check prevents switching the Registry mid-wait.
    if (
      createOffPeakSelectionFingerprint(provider) !==
        createOffPeakSelectionFingerprint(latestProvider) ||
      !isSameOAuthAccountMaterial(account, latestAccount) ||
      deps.getRegistryRevision() !== registryRevision
    )
      continue;
    return {
      ...selection,
      jwt,
      codingPlanApiKey,
      codingPlanAuthorization: account.accessToken.trim(),
      zcodeUserId: account.zcodeUserId,
      ...(accountScope ? { accountScope } : {}),
      ...(provider.baseURL ? { providerBaseURL: provider.baseURL } : {}),
    };
  }

  throw new OffPeakCodingPlanUnavailableError("selection_changed");
}

/**
 * A BigModel Team's organization/project must come from the same selected-connection resolution as the auth credentials.
 *
 * Off-Peak used to pass only the JWT and the Coding Plan key; the server had no BigModel access key
 * and could not reverse-look-up the Team Plan's organization/project. A legacy connection key may carry only projectId,
 * in which case sending a half set of identity headers is forbidden, to avoid the server validating against the wrong organization.
 */
export function buildOffPeakPlanIdentityHeaders(
  credentials: OffPeakCredentialSnapshot,
): Record<string, string> {
  if (credentials.kind !== "bigmodel-team") {
    return {};
  }
  const organizationId = credentials.organizationId?.trim() ?? "";
  const projectId = credentials.projectId?.trim() ?? "";
  if (!organizationId || !projectId) {
    return {};
  }
  return {
    "bigmodel-organization": organizationId,
    "bigmodel-project": projectId,
  };
}

/**
 * Build the dynamic auth material for one off-peak execution. Static facts such as Endpoint, model capabilities, and reasoning come from
 * the Built-in Provider / Model Config, and must not be sent down with a single dispatch again.
 */
export function buildOffPeakRequestAuth(params: {
  credentials: OffPeakCredentialSnapshot;
  ticketId: string;
}): { apiKey: string; headers: Record<string, string>; accountScope?: string } {
  return {
    // An Anthropic-compatible client sends x-api-key; the server still adjudicates by Authorization and the plan Key.
    apiKey: params.credentials.jwt,
    ...(params.credentials.accountScope ? { accountScope: params.credentials.accountScope } : {}),
    headers: {
      Authorization: `Bearer ${params.credentials.jwt}`,
      "X-Coding-Plan-Api-Key": params.credentials.codingPlanApiKey,
      "X-Off-Peak-Ticket-ID": params.ticketId,
      ...buildOffPeakPlanIdentityHeaders(params.credentials),
    },
  };
}

/** Redacted support snapshot visible to the renderer; credential plaintext always stays in host/service memory. */
export async function resolveOffPeakCodingPlanSupport(
  deps: OffPeakCredentialResolverDeps,
): Promise<OffPeakCodingPlanSupport> {
  try {
    const snapshot = await resolveOffPeakCredentials(deps);
    return {
      supported: true,
      kind: snapshot.kind,
      providerFamily: snapshot.providerFamily,
      providerId: snapshot.providerId,
    };
  } catch (error) {
    if (error instanceof OffPeakCodingPlanUnavailableError) {
      return { supported: false, reason: error.reason };
    }
    if (error instanceof OffPeakCredentialsUnavailableError) {
      return {
        supported: false,
        reason: error.missing === "jwt" ? "jwt_missing" : "connection_unavailable",
      };
    }
    throw error;
  }
}

/**
 * Upstream resolution of the mock gateway: proxy admitted messages to the user coding plan's anthropic-
 * compatible endpoint (real model, billed to the user's own key, dev/demo only).
 */
export async function resolveOffPeakMockUpstream(deps: {
  loadOAuthAccountMaterial: OffPeakCredentialResolverDeps["loadOAuthAccountMaterial"];
  getRegistryRevision: OffPeakCredentialResolverDeps["getRegistryRevision"];
  accountRequestAuthService: OffPeakCredentialResolverDeps["accountRequestAuthService"];
  resolveAccountProvider: OffPeakCredentialResolverDeps["resolveAccountProvider"];
  env?: NodeJS.ProcessEnv;
}): Promise<{ url: string; headers: Record<string, string> }> {
  const credentials = await resolveOffPeakCredentials(deps, {
    // The mock's own placeholder must not be used to proxy upstream; resolve the real selected connection here.
    allowMockCredentials: false,
  });
  if (!credentials.providerBaseURL) {
    throw new Error("off-peak mock upstream requires a selected coding plan provider endpoint");
  }
  return {
    url: `${credentials.providerBaseURL.replace(/\/$/, "")}/v1/messages`,
    headers: {
      "x-api-key": credentials.codingPlanApiKey,
      authorization: `Bearer ${credentials.codingPlanApiKey}`,
    },
  };
}

/**
 * origin resolver (memoized): mock mode lazily starts the in-process gateway (fixed port, multiple instances reuse the same
 * ticket state via EADDRINUSE); real mode points at the spark API origin. It is also safe for the node service assembly and the host dispatch
 * to each hold a resolver: whoever binds first owns the gateway, the other side reuses it externally.
 */
export function createOffPeakOriginResolver(deps: {
  logger: ServiceLogger;
  resolveUpstream: () => Promise<{ url: string; headers: Record<string, string> }>;
  env?: NodeJS.ProcessEnv;
}): { resolveOrigin: () => Promise<string>; close: () => Promise<void> } {
  const env = deps.env ?? process.env;
  let originPromise: Promise<string> | null = null;
  let closeGateway: (() => Promise<void>) | null = null;
  return {
    resolveOrigin: () => {
      if (!originPromise) {
        originPromise = (async () => {
          if (!isOffPeakMockEnabled(env)) {
            return new URL(buildRuntimeSparkApiUrl(env, "/")).origin;
          }
          const gateway = await startOffPeakMockGateway({
            logger: deps.logger,
            resolveUpstream: deps.resolveUpstream,
          });
          if (!gateway.external) closeGateway = gateway.close;
          return gateway.origin;
        })().catch((error) => {
          originPromise = null; // Retry is allowed after failure (e.g. a briefly occupied port)
          throw error;
        });
      }
      return originPromise;
    },
    close: async () => {
      const close = closeGateway;
      closeGateway = null;
      if (close) await close();
    },
  };
}
