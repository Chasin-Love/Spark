import { z } from "zod";
import { projectTokenSuccessCodeSchema } from "./project-access-token-response.js";
import { API_KEY_USAGE_SCENE } from "./api-key-usage-scene.js";
import {
  ProjectAccessTokenCache,
  ProjectAccessTokenError,
  ProjectAccessTokenHttpStatusError,
  projectAccessTokenRequestFailureCode,
  ProjectAccessTokenTransientError,
} from "./project-access-token.js";
import { SPARK_VERSION } from "./version.js";
import { isCredentialDecryptError } from "./oauth.js";

const MAX_TOKEN_ISSUE_ATTEMPTS = 2;
const MIN_RATE_LIMIT_RETRY_DELAY_MS = 250;
const MAX_RATE_LIMIT_RETRY_DELAY_MS = 1_000;
// Names the vendor server gives its default organisation and project. They are wire data, not UI
// text, so the original server wording must stay matchable (English wording kept for other servers).
const DEFAULT_ORGANIZATION_NAMES = ["默认机构", "Default organization"] as const;
const DEFAULT_PROJECT_NAMES = ["默认项目", "Default project"] as const;
const customerSchema = z.object({
  organizations: z
    .array(
      z.object({
        organizationId: z.string(),
        organizationName: z.string().nullish(),
        projects: z
          .array(
            z.object({
              projectId: z.string(),
              projectName: z.string().nullish(),
              projectType: z.union([z.string(), z.number()]).nullish(),
            }),
          )
          .default([]),
      }),
    )
    .default([]),
});
const keySchema = z.object({
  apiKey: z.string().trim().min(1),
  name: z.string().nullish(),
  keyType: z.number().nullish(),
});
const envelopeSchema = z.object({
  code: projectTokenSuccessCodeSchema,
  data: z.unknown(),
});

export interface ProjectAccessTokenInput {
  readonly rejectedProjectTokenFingerprint?: string;
  readonly origin: string;
  readonly family: "bigmodel" | "zai";
  readonly loginToken: string;
  readonly accountId: string;
  /** Keep each caller's existing project selection; the CLI default project does not exclude team types. */
  readonly personalProjectSelection?: "non-team" | "default";
  readonly team?: {
    readonly organizationId: string;
    readonly projectId: string;
  };
}

export interface ProjectAccessTokenMaterial {
  readonly token: string;
  readonly apiKeyId: string;
  readonly organizationId: string;
  readonly projectId: string;
}

const locationSchema = z.object({
  organizationId: z.string().min(1),
  projectId: z.string().min(1),
  apiKeyId: z.string().min(1),
});
type KeyLocation = z.infer<typeof locationSchema>;
interface LoginSession {
  token: string;
  generation: string;
  locations: Map<string, Promise<KeyLocation>>;
  cache: ProjectAccessTokenCache;
}

/** The Host/CLI each hold an instance; the network is injected by the existing adapter, and credentials do not enter config or disk. */
export class ProjectAccessTokenClient {
  readonly #sessions = new Map<string, LoginSession>();
  #generation = 0;

  constructor(
    private readonly options: {
      request(url: string, init: RequestInit): Promise<unknown>;
      observe?(event: { family: string; stage: "resolve"; code: string }): void;
      locationStore?: {
        load(key: string): Promise<string | null>;
        save(key: string, value: string, assertCurrent?: () => void): Promise<void>;
        delete(key: string, assertCurrent?: () => void): Promise<void>;
        recoverUnreadable?(key: string, assertCurrent: () => void): Promise<string | null>;
      };
      now?: () => number;
      random?: () => number;
    },
  ) {}

  clear(): void {
    for (const session of this.#sessions.values()) session.cache.clear();
    this.#sessions.clear();
  }

  async resolve(input: ProjectAccessTokenInput): Promise<ProjectAccessTokenMaterial> {
    const origin = new URL(input.origin).origin;
    const loginToken = input.loginToken.trim().replace(/^Bearer\s+/i, "");
    if (!loginToken || !input.accountId.trim()) throw new Error("project_token_login_required");
    const sessionKey = JSON.stringify([origin, input.family]);
    let session = this.#sessions.get(sessionKey);
    if (!session || session.token !== loginToken) {
      session?.cache.clear();
      session = {
        token: loginToken,
        generation: String(++this.#generation),
        locations: new Map(),
        cache: new ProjectAccessTokenCache({
          now: this.options.now,
          random: this.options.random,
          onRefreshDeferred: () =>
            this.options.observe?.({
              family: input.family,
              stage: "resolve",
              code: "project_token_refresh_deferred",
            }),
        }),
      };
      this.#sessions.set(sessionKey, session);
    }
    const current = session;
    const assertCurrent = () => {
      if (this.#sessions.get(sessionKey) !== current)
        throw new ProjectAccessTokenError("project_token_scope_invalidated");
    };
    const headers = {
      Authorization: `Bearer ${loginToken}`,
      "Content-Type": "application/json",
    };
    const request = async (url: string, init: RequestInit) => {
      assertCurrent();
      const result = await this.options.request(url, init);
      assertCurrent();
      return result;
    };
    try {
      const selection = input.team ? null : (input.personalProjectSelection ?? "non-team");
      const locationKey = JSON.stringify([input.accountId, input.team ?? null, selection]);
      const storageKey = `project-key-location:v1:${encodeURIComponent(JSON.stringify([origin, input.family, input.accountId, input.team ?? null, API_KEY_USAGE_SCENE.CODING_PLAN, selection]))}`;
      let pending = current.locations.get(locationKey);
      if (!pending) {
        pending = (async () => {
          let saved: string | null | undefined;
          try {
            saved = await this.options.locationStore?.load(storageKey);
          } catch (error) {
            // The exception branch must also validate the generation first; a late failure after clear must not trigger recovery side effects.
            assertCurrent();
            if (!isCredentialDecryptError(error) || !this.options.locationStore?.recoverUnreadable)
              throw error;
            // The recovery port itself may hit an IO error; keep a fixed diagnostic first, to avoid losing the decryption clue after the outer error is normalized.
            this.options.observe?.({
              family: input.family,
              stage: "resolve",
              code: "project_token_location_unreadable",
            });
            // The location is a rebuildable cache, not a login fact. The recovery port re-reads under the shared lock and deletes only the records that are still bad.
            saved = await this.options.locationStore.recoverUnreadable(storageKey, assertCurrent);
            assertCurrent();
            this.options.observe?.({
              family: input.family,
              stage: "resolve",
              code: "project_token_location_recovery",
            });
          }
          assertCurrent();
          if (saved) {
            let parsed: unknown;
            try {
              parsed = JSON.parse(saved);
            } catch {
              /* A corrupt record is rebuilt through the normal metadata flow.*/
            }
            const value = locationSchema.safeParse(parsed);
            if (
              value.success &&
              (!input.team ||
                (value.data.organizationId === input.team.organizationId &&
                  value.data.projectId === input.team.projectId))
            )
              return value.data;
          }
          const result = await this.#resolveLocation(input, origin, loginToken, request);
          assertCurrent();
          await this.options.locationStore?.save(storageKey, JSON.stringify(result), assertCurrent);
          assertCurrent();
          return result;
        })();
        current.locations.set(locationKey, pending);
        void pending.catch(() => {
          if (current.locations.get(locationKey) === pending) current.locations.delete(locationKey);
        });
      }
      const location = await pending;
      assertCurrent();
      const value = await current.cache.resolve(
        {
          origin,
          family: input.family,
          accountId: input.accountId,
          ...location,
          usageScene: API_KEY_USAGE_SCENE.CODING_PLAN,
          loginGeneration: current.generation,
        },
        async (hasValidFallback) => {
          let raw: unknown;
          // A transient failure of the first signing used to terminate the whole round directly; retry once only within the same pending with a known Key ID.
          // Querying/creating a Key or OAuth is not included in the retry, and after a failure the generation is checked first, to prevent an old account from continuing to issue.
          for (let attempt = 1; ; attempt++) {
            try {
              raw = await request(
                `${keyListUrl(origin, location)}/${encodeURIComponent(location.apiKeyId)}/access_tokens`,
                {
                  method: "POST",
                  headers,
                  body: JSON.stringify({ clientType: "forge", clientVersion: SPARK_VERSION }),
                },
              );
              break;
            } catch (error) {
              assertCurrent();
              const failure =
                error instanceof ProjectAccessTokenTransientError ? error.failure : undefined;
              const retryable =
                failure?.kind === "network" ||
                failure?.kind === "timeout" ||
                (failure?.kind === "http" &&
                  (failure.status === 429 || (failure.status >= 500 && failure.status < 600)));
              // When refreshing early with an already usable PAT, go straight to the degrade of the same pending, to avoid waiting one more round of timeout.
              if (attempt >= MAX_TOKEN_ISSUE_ATTEMPTS || !retryable || hasValidFallback())
                throw error;
              if (failure?.kind === "http" && failure.status === 429) {
                const requestedDelay = failure.retryAfterMs;
                if (requestedDelay !== undefined && requestedDelay > MAX_RATE_LIMIT_RETRY_DELAY_MS)
                  throw error;
                const minimumDelay = Math.max(
                  MIN_RATE_LIMIT_RETRY_DELAY_MS,
                  Number.isFinite(requestedDelay) ? requestedDelay! : 0,
                );
                const random = Math.max(0, Math.min(1, (this.options.random ?? Math.random)()));
                const delay =
                  minimumDelay +
                  Math.floor((MAX_RATE_LIMIT_RETRY_DELAY_MS - minimumDelay) * random);
                // A rate limit must not be followed by a repeated request immediately; a long Retry-After is not cut short for retry, and is handed back to the upper layer.
                await new Promise((resolve) => setTimeout(resolve, delay));
                assertCurrent();
              }
              this.options.observe?.({
                family: input.family,
                stage: "resolve",
                code: "project_token_request_retry",
              });
            }
          }
          // Only a clear non-existence abandons the ID; permission / network / switch errors must not trigger creation or Key fallback.
          if (raw && typeof raw === "object" && "code" in raw && raw.code === 404) {
            current.locations.delete(locationKey);
            await this.options.locationStore?.delete(storageKey, assertCurrent);
          }
          return raw;
        },
        input.rejectedProjectTokenFingerprint,
      );
      assertCurrent();
      if (!value.enabled) throw new Error("project_token_disabled");
      return { token: value.token, ...location };
    } catch (error) {
      // An upstream error body or network exception may carry credentials; propagate only a fixed error code, and keep no raw cause/message.
      // A request failure already structurally categorized by the adapter is projected by category, and other unknown exceptions are still classified as request_failed.
      const code =
        error instanceof ProjectAccessTokenError
          ? error.code
          : error instanceof ProjectAccessTokenTransientError ||
              error instanceof ProjectAccessTokenHttpStatusError
            ? projectAccessTokenRequestFailureCode(error.failure)
            : error instanceof Error &&
                [
                  "project_token_disabled",
                  "project_token_project_unavailable",
                  "project_token_invalid_response",
                ].includes(error.message)
              ? error.message
              : "project_token_request_failed";
      this.options.observe?.({ family: input.family, stage: "resolve", code });
      throw new Error(code);
    }
  }

  async #resolveLocation(
    input: ProjectAccessTokenInput,
    origin: string,
    loginToken: string,
    request: (url: string, init: RequestInit) => Promise<unknown>,
  ): Promise<KeyLocation> {
    // customerInfo requires a bare business token; rejecting the Bearer format would be misjudged as login expiry.
    const headers = {
      Authorization: loginToken,
      "Content-Type": "application/json",
    };
    const customer = customerSchema.safeParse(
      readData(
        await request(`${origin}/api/biz/customer/getCustomerInfo`, {
          method: "GET",
          headers,
        }),
      ),
    );
    if (!customer.success) throw new Error("project_token_invalid_response");
    const organizations = customer.data.organizations;
    let location = input.team;
    if (location) {
      if (
        !organizations.some(
          (org) =>
            org.organizationId.trim() === location!.organizationId.trim() &&
            org.projects.some((p) => p.projectId.trim() === location!.projectId.trim()),
        )
      )
        throw new Error("project_token_project_unavailable");
    } else {
      const personal =
        input.personalProjectSelection === "default"
          ? organizations
          : organizations
              .map((org) => ({
                ...org,
                projects: org.projects.filter((p) => String(p.projectType ?? "").trim() !== "2"),
              }))
              .filter((org) => org.organizationId && org.projects.length);
      const org =
        personal.find((org) => DEFAULT_ORGANIZATION_NAMES.some((n) => org.organizationName?.includes(n))) ??
        personal[0];
      const project =
        org?.projects.find((p) => DEFAULT_PROJECT_NAMES.some((n) => p.projectName?.includes(n))) ??
        org?.projects[0];
      if (!org?.organizationId || !project?.projectId)
        throw new Error("project_token_project_unavailable");
      location = {
        organizationId: org.organizationId,
        projectId: project.projectId,
      };
    }
    const url = keyListUrl(origin, location);
    const name = input.team ? "forge-team-api-key" : "forge-api-key";
    const keyHeaders = input.team
      ? {
          ...headers,
          Authorization: loginToken,
          "bigmodel-organization": location.organizationId,
          "bigmodel-project": location.projectId,
        }
      : {
          ...headers,
          // Personal Key management keeps the existing format, and must not apply the authentication convention of customerInfo.
          Authorization: input.family === "zai" ? `Bearer ${loginToken}` : loginToken,
        };
    const list = z
      .array(z.unknown())
      .safeParse(readData(await request(url, { method: "GET", headers: keyHeaders })));
    if (!list.success) throw new Error("project_token_invalid_response");
    // The list may contain unrelated bad entries. When a personal entry of the same name lacks an ID, repeated creation is forbidden; teams reuse only valid entries.
    const candidate = list.data.find((entry) => {
      if (!entry || typeof entry !== "object" || !("name" in entry) || entry.name !== name)
        return false;
      if (!input.team) return true;
      const parsed = keySchema.safeParse(entry);
      return parsed.success && parsed.data.keyType === 2;
    });
    const rawKey =
      candidate ??
      readData(
        await request(url, {
          method: "POST",
          headers: keyHeaders,
          body: JSON.stringify({
            name,
            ...(input.team ? { keyType: 2 } : {}),
            usageScene: API_KEY_USAGE_SCENE.CODING_PLAN,
          }),
        }),
      );
    const key = keySchema.safeParse(rawKey);
    if (!key.success || (input.team && (key.data.name !== name || key.data.keyType !== 2)))
      throw new Error("project_token_invalid_response");
    return { ...location, apiKeyId: key.data.apiKey };
  }
}

function keyListUrl(
  origin: string,
  location: { organizationId: string; projectId: string },
): string {
  return `${origin}/api/biz/v1/organization/${encodeURIComponent(location.organizationId)}/projects/${encodeURIComponent(location.projectId)}/api_keys`;
}

function readData(raw: unknown): unknown {
  const value = envelopeSchema.safeParse(raw);
  if (!value.success) throw new Error("project_token_invalid_response");
  return value.data.data;
}
