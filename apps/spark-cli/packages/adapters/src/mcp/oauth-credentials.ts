import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/client";
import type { SharedSparkCredentialStore } from "../auth/shared-credentials.js";

export const MCP_OAUTH_CANONICAL_CREDENTIALS_KEY = "authorization_credentials";
export const MCP_OAUTH_LEGACY_CLIENT_KEY = "client_information";
export const MCP_OAUTH_LEGACY_TOKENS_KEY = "tokens";
export const MCP_OAUTH_CREDENTIALS_VERSION = 2;
export const MCP_OAUTH_SUPPORTED_CREDENTIAL_VERSIONS = new Set([1, MCP_OAUTH_CREDENTIALS_VERSION]);

/**
 * canonical credential pair。
 *
 * \`generation\`, \`obtained_at\`, \`expires_at\`, and \`issuer\` are all **optional new fields**, no version bump:
 * Appending optional fields is backward compatible for old readers (they ignore unknown fields); a version bump would instead make un-upgraded
 * CLI/desktop ignore the new record as an unknown version and fall back to the legacy mirror, losing the pair guarantee.
 */
export interface McpOAuthCanonicalCredentials {
  client_information: OAuthClientInformationMixed;
  /** Absolute expiry instant (epoch ms) derived from \`expires_in\` and \`obtained_at\`.*/
  expires_at?: number;
  /**
   * A random id unique to each publication.
   *
   * \`published_by\` cannot be reused: it is a transaction id derived from OAuth state, and multiple refreshes of the same transaction do not change it,
   * so it cannot serve the follower's generation-watch and invalidation CAS duties. A random id also eliminates ABA.
   */
  generation?: string;
  /** Authorization server issuer. Kept as a field only for now; not part of the credential key keying.*/
  issuer?: string;
  /** Token acquisition time (epoch ms). \`OAuthTokens\` has only \`expires_in\`; without it the real expiry cannot be computed across processes.*/
  obtained_at?: number;
  published_by: string;
  tokens: OAuthTokens;
  version: 1 | typeof MCP_OAUTH_CREDENTIALS_VERSION;
}

export interface CanonicalCredentialSnapshot {
  clientInformation: OAuthClientInformationMixed;
  expiresAt?: number;
  generation: string;
  issuer?: string;
  obtainedAt?: number;
  /** Raw JSON, for compare-and-delete.*/
  raw: string;
  tokens: OAuthTokens;
}

export function mcpOAuthCredentialKey(keyPrefix: string, name: string): string {
  return `${keyPrefix}:${name}`;
}

export function createCredentialGeneration(): string {
  return randomBytes(16).toString("hex");
}

/**
 * Migration-period baseline: old records have no \`generation\`, so a stable hash of the canonical raw content stands in.
 * Any content change means a generation change, which is enough for the follower's "did the generation change" judgment.
 */
export function resolveCredentialGeneration(
  canonical: McpOAuthCanonicalCredentials,
  raw: string,
): string {
  if (typeof canonical.generation === "string" && canonical.generation.length > 0) {
    return canonical.generation;
  }
  return `legacy-${createHash("sha256").update(raw).digest("hex").slice(0, 32)}`;
}

export function isCanonicalCredentials(value: unknown): value is McpOAuthCanonicalCredentials {
  if (
    !isRecord(value) ||
    typeof value.version !== "number" ||
    !MCP_OAUTH_SUPPORTED_CREDENTIAL_VERSIONS.has(value.version)
  ) {
    return false;
  }
  if (typeof value.published_by !== "string" || value.published_by.length === 0) return false;
  if (!isRecord(value.client_information) || !isRecord(value.tokens)) return false;
  return (
    typeof value.client_information.client_id === "string" &&
    typeof value.tokens.access_token === "string" &&
    typeof value.tokens.token_type === "string"
  );
}

/**
 * Reads only the canonical pair; no legacy compatibility derivation.
 *
 * Phase 2's baseline generation and Phase 1's refresh both need only canonical; the legacy mirror's
 * interleaved compatibility logic stays inside the provider.
 */
export async function loadCanonicalCredentials(
  credentialStore: SharedSparkCredentialStore,
  keyPrefix: string,
): Promise<CanonicalCredentialSnapshot | undefined> {
  const key = mcpOAuthCredentialKey(keyPrefix, MCP_OAUTH_CANONICAL_CREDENTIALS_KEY);
  const raw = await credentialStore.load(key);
  if (!raw) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isCanonicalCredentials(parsed)) return undefined;
  return {
    clientInformation: parsed.client_information,
    ...(parsed.expires_at === undefined ? {} : { expiresAt: parsed.expires_at }),
    generation: resolveCredentialGeneration(parsed, raw),
    ...(parsed.issuer === undefined ? {} : { issuer: parsed.issuer }),
    ...(parsed.obtained_at === undefined ? {} : { obtainedAt: parsed.obtained_at }),
    raw,
    tokens: parsed.tokens,
  };
}

export interface PublishCanonicalCredentialsInput {
  clientInformation: OAuthClientInformationMixed;
  issuer?: string;
  obtainedAt?: number;
  publishedBy: string;
  tokens: OAuthTokens;
}

export interface PublishedCanonicalCredentials {
  canonical: McpOAuthCanonicalCredentials;
  generation: string;
  legacyClientRaw: string;
  legacyTokensRaw: string;
  raw: string;
}

/**
 * Atomically publishes the canonical pair and the legacy mirror.
 *
 * client and refresh token must come from the same authorization, so all three keys must be written in one
 * cross-process read-modify-write critical section of the shared credential store; separate overwrites could leave the last-written client and token from
 * different transactions. The legacy mirror is maintained during the compatibility window so un-upgraded CLI/Desktop can still read.
 */
export async function publishCanonicalCredentials(
  credentialStore: SharedSparkCredentialStore,
  keyPrefix: string,
  input: PublishCanonicalCredentialsInput,
): Promise<PublishedCanonicalCredentials> {
  const obtainedAt = input.obtainedAt ?? Date.now();
  const expiresAt =
    typeof input.tokens.expires_in === "number" && Number.isFinite(input.tokens.expires_in)
      ? obtainedAt + input.tokens.expires_in * 1000
      : undefined;
  const generation = createCredentialGeneration();
  const canonical: McpOAuthCanonicalCredentials = {
    client_information: input.clientInformation,
    ...(expiresAt === undefined ? {} : { expires_at: expiresAt }),
    generation,
    ...(input.issuer === undefined ? {} : { issuer: input.issuer }),
    obtained_at: obtainedAt,
    published_by: input.publishedBy,
    tokens: input.tokens,
    version: MCP_OAUTH_CREDENTIALS_VERSION,
  };
  const raw = JSON.stringify(canonical);
  const legacyClientRaw = JSON.stringify(input.clientInformation);
  const legacyTokensRaw = JSON.stringify(input.tokens);
  await credentialStore.saveMany({
    [mcpOAuthCredentialKey(keyPrefix, MCP_OAUTH_CANONICAL_CREDENTIALS_KEY)]: raw,
    [mcpOAuthCredentialKey(keyPrefix, MCP_OAUTH_LEGACY_CLIENT_KEY)]: legacyClientRaw,
    [mcpOAuthCredentialKey(keyPrefix, MCP_OAUTH_LEGACY_TOKENS_KEY)]: legacyTokensRaw,
  });
  return { canonical, generation, legacyClientRaw, legacyTokensRaw, raw };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Safety margin for treating an access token as near expiry.*/
export const MCP_OAUTH_EXPIRY_SKEW_MS = 30_000;

/**
 * Whether the token needs refreshing before being handed to a request header.
 *
 * Without \`expires_at\` (old record, or the server returned no \`expires_in\`) the token is always treated as near expiry: \`OAuthTokens\` carries no acquisition
 * time, so the real expiry cannot be computed; better to enter the lock and try one refresh than to send out a possibly expired token.
 */
export function isCanonicalTokenNearExpiry(
  snapshot: Pick<CanonicalCredentialSnapshot, "expiresAt">,
  now = Date.now(),
  skewMs = MCP_OAUTH_EXPIRY_SKEW_MS,
): boolean {
  if (typeof snapshot.expiresAt !== "number" || !Number.isFinite(snapshot.expiresAt)) return true;
  return now >= snapshot.expiresAt - skewMs;
}

export type CanonicalInvalidationScope = "tokens" | "all";

/**
 * Conditional invalidation against the canonical snapshot.
 *
 * Deletes only when the canonical current value still equals \`expectedRaw\`, so when another transaction has already published a new pair, this
 * invalidation is abandoned as a whole and never deletes the winner by mistake. \`tokens\` keeps the legacy client as the seed for re-authorization; \`all\` is for
 * \`invalid_client\`, where client and token must be dropped as a pair.
 */
export async function invalidateCanonicalCredentials(
  credentialStore: SharedSparkCredentialStore,
  keyPrefix: string,
  expectedRaw: string,
  scope: CanonicalInvalidationScope,
): Promise<boolean> {
  const canonicalKey = mcpOAuthCredentialKey(keyPrefix, MCP_OAUTH_CANONICAL_CREDENTIALS_KEY);
  const keysToDelete = [
    canonicalKey,
    mcpOAuthCredentialKey(keyPrefix, MCP_OAUTH_LEGACY_TOKENS_KEY),
  ];
  if (scope === "all") {
    keysToDelete.push(mcpOAuthCredentialKey(keyPrefix, MCP_OAUTH_LEGACY_CLIENT_KEY));
  }
  return await credentialStore.deleteManyIfValue(canonicalKey, expectedRaw, keysToDelete);
}

export interface CredentialPairSnapshot {
  clientInformation?: OAuthClientInformationMixed;
  expiresAt?: number;
  /** The canonical generation when canonical exists; content-derived when only legacy exists, still usable for watching generation changes.*/
  generation?: string;
  issuer?: string;
  obtainedAt?: number;
  /** Canonical raw JSON; undefined when only legacy exists (canonical CAS impossible).*/
  raw?: string;
  source: "canonical" | "legacy";
  tokens?: OAuthTokens;
}

/**
 * Reads the canonical and legacy mirror and derives one usable pair per the compatibility rules.
 */
export async function loadCredentialPair(
  credentialStore: SharedSparkCredentialStore,
  keyPrefix: string,
): Promise<CredentialPairSnapshot | undefined> {
  const canonicalKey = mcpOAuthCredentialKey(keyPrefix, MCP_OAUTH_CANONICAL_CREDENTIALS_KEY);
  const legacyClientKey = mcpOAuthCredentialKey(keyPrefix, MCP_OAUTH_LEGACY_CLIENT_KEY);
  const legacyTokensKey = mcpOAuthCredentialKey(keyPrefix, MCP_OAUTH_LEGACY_TOKENS_KEY);
  const values = await credentialStore.loadMany([canonicalKey, legacyClientKey, legacyTokensKey]);
  return deriveCredentialPair({
    canonicalRaw: values[canonicalKey] ?? undefined,
    legacyClientRaw: values[legacyClientKey] ?? undefined,
    legacyTokensRaw: values[legacyTokensKey] ?? undefined,
  });
}

/**
 * Pair derivation rules for the compatibility window (pure function, no I/O).
 *
 * Extracted as a pure function so callers that already hold the raw snapshot (the provider, which needs the raw value for compare-and-delete)
 * reuse the same rules instead of reading the credential file again; writing these interleaved compatibility branches twice would diverge.
 *
 * Background: during the compatibility window the CLI and desktop may be different versions; old processes write only legacy keys, new processes write
 * canonical + mirror. What is judged here is "without a generation in the old format, can a legacy change be proven to belong to
 * the same authorization".
 */
export function deriveCredentialPair(input: {
  canonicalRaw?: string;
  legacyClientRaw?: string;
  legacyTokensRaw?: string;
}): CredentialPairSnapshot | undefined {
  const canonicalParsed = parseJson<unknown>(input.canonicalRaw);
  const canonical =
    canonicalParsed !== undefined && isCanonicalCredentials(canonicalParsed)
      ? canonicalParsed
      : undefined;
  const legacyClient = parseJson<OAuthClientInformationMixed>(input.legacyClientRaw);
  const legacyTokens = parseJson<OAuthTokens>(input.legacyTokensRaw);

  if (canonical && input.canonicalRaw) {
    const canonicalSnapshot: CredentialPairSnapshot = {
      clientInformation: canonical.client_information,
      ...(canonical.expires_at === undefined ? {} : { expiresAt: canonical.expires_at }),
      generation: resolveCredentialGeneration(canonical, input.canonicalRaw),
      ...(canonical.issuer === undefined ? {} : { issuer: canonical.issuer }),
      ...(canonical.obtained_at === undefined ? {} : { obtainedAt: canonical.obtained_at }),
      raw: input.canonicalRaw,
      source: "canonical",
      tokens: canonical.tokens,
    };
    if (canonical.version === 1) {
      const canAdoptLegacyTokens =
        legacyTokens !== undefined &&
        (!legacyClient || isDeepStrictEqual(legacyClient, canonical.client_information));
      if (canAdoptLegacyTokens) {
        return {
          clientInformation: legacyClient ?? canonical.client_information,
          source: "legacy",
          tokens: legacyTokens,
        };
      }
      // After v1 is published the legacy mirror is deleted, so no mirror is the normal steady state; applying v2's
      // mirror-invalidation rule to it would discard still-valid canonical tokens and force every upgraded user to re-authorize.
      return canonicalSnapshot;
    }
    if (!legacyTokens) {
      // After an old provider invalidates tokens, the invalidation must hold; old tokens must not be resurrected from canonical.
      return { clientInformation: legacyClient, source: "legacy" };
    }
    if (isDeepStrictEqual(legacyTokens, canonical.tokens)) {
      return legacyClient ? canonicalSnapshot : { source: "legacy", tokens: legacyTokens };
    }
    if (legacyClient && isDeepStrictEqual(legacyClient, canonical.client_information)) {
      // When the client is unchanged, a legacy token is confirmed to be the same identity's old-provider refresh result.
      return { clientInformation: legacyClient, source: "legacy", tokens: legacyTokens };
    }
    // When both client and token changed and there is no generation, same-transaction provenance cannot be proven: keep the client, re-authorize,
    // and never speculatively splice authentication assets.
    return { clientInformation: legacyClient, source: "legacy" };
  }

  if (!legacyClient && !legacyTokens) return undefined;
  return {
    clientInformation: legacyClient,
    source: "legacy",
    ...(legacyTokens ? { tokens: legacyTokens } : {}),
  };
}

function parseJson<T>(raw: string | undefined): T | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}
