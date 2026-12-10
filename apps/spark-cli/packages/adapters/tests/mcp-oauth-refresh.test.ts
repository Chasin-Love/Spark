import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createSharedSparkCredentialStore,
  type SharedSparkCredentialStore,
} from "../src/auth/shared-credentials.js";
import {
  loadCanonicalCredentials,
  publishCanonicalCredentials,
} from "../src/mcp/oauth-credentials.js";
import {
  MCP_OAUTH_INTERACTIVE_REQUIRED_ERROR_CODE,
  MCP_OAUTH_TEMPORARY_REFRESH_FAILURE_ERROR_CODE,
} from "../src/mcp/oauth-errors.js";
import { createMcpOAuthTokenProvider } from "../src/mcp/oauth-provider.js";
import { createCredentialKeyPrefix } from "../src/mcp/oauth.js";

const MCP_SCOPE = "mcp:tools";
const servers: Server[] = [];
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map(closeServer));
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  );
});

interface TokenEndpointBehaviour {
  /** Holds the token response until release() is called. Used to construct a barrier.*/
  gate?: Promise<void>;
  respond: (body: URLSearchParams) => { status: number; payload: unknown };
}

interface FakeAuthorizationServer {
  baseUrl: string;
  discoveryRequests: number;
  refreshRequests: Array<Record<string, string>>;
}

async function startFakeAuthorizationServer(
  behaviour: TokenEndpointBehaviour,
): Promise<FakeAuthorizationServer> {
  const state: FakeAuthorizationServer = {
    baseUrl: "",
    discoveryRequests: 0,
    refreshRequests: [],
  };
  const server = createServer((req, res) => {
    void handle(req, res).catch(() => res.destroy());
  });
  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      state.discoveryRequests += 1;
      sendJson(res, 200, {
        authorization_servers: [state.baseUrl],
        resource: `${state.baseUrl}/mcp`,
        scopes_supported: [MCP_SCOPE],
      });
      return;
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      state.discoveryRequests += 1;
      sendJson(res, 200, {
        issuer: state.baseUrl,
        authorization_endpoint: `${state.baseUrl}/authorize`,
        token_endpoint: `${state.baseUrl}/token`,
        grant_types_supported: ["authorization_code", "refresh_token"],
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/token") {
      const body = new URLSearchParams(await readBody(req));
      state.refreshRequests.push(Object.fromEntries(body.entries()));
      if (behaviour.gate) await behaviour.gate;
      const { status, payload } = behaviour.respond(body);
      sendJson(res, status, payload);
      return;
    }
    res.writeHead(404).end();
  }
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fake AS is not listening");
  state.baseUrl = `http://127.0.0.1:${address.port}`;
  return state;
}

interface SeededCredentials {
  credentialStore: SharedSparkCredentialStore;
  keyPrefix: string;
  mcpUrl: string;
}

async function seedCredentials(input: {
  authBaseUrl: string;
  expiresInSeconds?: number;
  /** When true, writes a legacy record without obtained_at/expires_at (the v1/v2 migration scene).*/
  legacyWithoutTimestamps?: boolean;
  secret: string;
}): Promise<SeededCredentials> {
  const directory = await mkdtemp(join(tmpdir(), "zcode-mcp-oauth-refresh-"));
  temporaryDirectories.push(directory);
  const credentialStore = createSharedSparkCredentialStore({
    env: { SPARK_CREDENTIAL_SECRET: input.secret },
    filePath: join(directory, "credentials.json"),
  });
  const mcpUrl = `${input.authBaseUrl}/mcp`;
  const oauthConfig = { type: "authorization_code" as const, scope: MCP_SCOPE };
  const keyPrefix = createCredentialKeyPrefix("refresh-test", mcpUrl, oauthConfig);
  const tokens = {
    access_token: "seeded-access-token",
    refresh_token: "seeded-refresh-token",
    token_type: "Bearer",
    ...(input.expiresInSeconds === undefined ? {} : { expires_in: input.expiresInSeconds }),
  };
  if (input.legacyWithoutTimestamps) {
    // Legacy format: neither generation nor obtained_at/expires_at.
    await credentialStore.saveMany({
      [`${keyPrefix}:authorization_credentials`]: JSON.stringify({
        client_information: { client_id: "seeded-client" },
        published_by: "legacy-publisher",
        tokens,
        version: 2,
      }),
      [`${keyPrefix}:client_information`]: JSON.stringify({ client_id: "seeded-client" }),
      [`${keyPrefix}:tokens`]: JSON.stringify(tokens),
    });
  } else {
    await publishCanonicalCredentials(credentialStore, keyPrefix, {
      clientInformation: { client_id: "seeded-client" },
      // Deliberately already near-expiry, so token() takes the refresh path.
      obtainedAt: Date.now() - 3_600_000,
      publishedBy: "seed",
      tokens,
    });
  }
  return { credentialStore, keyPrefix, mcpUrl };
}

function createProvider(seeded: SeededCredentials) {
  return createMcpOAuthTokenProvider({
    config: { type: "authorization_code", scope: MCP_SCOPE },
    credentialStore: seeded.credentialStore,
    keyPrefix: seeded.keyPrefix,
    serverName: "refresh-test",
    serverUrl: seeded.mcpUrl,
  });
}

describe("MCP OAuth refresh single-flight", () => {
  it.each(["malformed", { invalid: true }, null])("refreshes JSON-loaded malformed expiry %j through the real provider", async (expiry) => {
    const authServer = await startFakeAuthorizationServer({respond: () => ({status: 200, payload: {access_token: "validated-rotated-token", refresh_token: "validated-rotated-refresh", expires_in: 3600, token_type: "Bearer"}})});
    const seeded = await seedCredentials({authBaseUrl: authServer.baseUrl, expiresInSeconds: 10, secret: "synthetic-malformed-expiry-secret"});
    const key = `${seeded.keyPrefix}:authorization_credentials`;
    const raw = await seeded.credentialStore.load(key);
    const corrupted = JSON.parse(raw!); corrupted.expires_at = expiry;
    await seeded.credentialStore.save(key, JSON.stringify(corrupted));
    await expect(createProvider(seeded).token()).resolves.toBe("validated-rotated-token");
    expect(authServer.refreshRequests).toHaveLength(1);
  });

  it("coalesces concurrent near-expiry refreshes into one token request", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const authServer = await startFakeAuthorizationServer({
      gate,
      respond: () => ({
        status: 200,
        payload: {
          access_token: "rotated-access-token",
          expires_in: 3600,
          refresh_token: "rotated-refresh-token",
          token_type: "Bearer",
        },
      }),
    });
    const seeded = await seedCredentials({
      authBaseUrl: authServer.baseUrl,
      expiresInSeconds: 10,
      secret: "refresh-coalesce-secret",
    });

    // Two independent providers (equivalent to two connections / two processes) see the near-expiry token at the same time.
    const first = createProvider(seeded);
    const second = createProvider(seeded);
    const firstToken = first.token();
    // The second is released only after the first request genuinely hits the token endpoint, guaranteeing overlap.
    for (let attempt = 0; attempt < 100 && authServer.refreshRequests.length === 0; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const secondToken = second.token();
    release();

    await expect(firstToken).resolves.toBe("rotated-access-token");
    await expect(secondToken).resolves.toBe("rotated-access-token");
    // Root cause 1 fix: concurrently refreshing with the same rotation refresh token hits server-side reuse-detection,
    // revoking the whole token family. The in-lock reread lets a waiter reuse the winner's result directly, with zero second requests.
    expect(authServer.refreshRequests).toHaveLength(1);
    expect(authServer.refreshRequests[0]).toMatchObject({
      grant_type: "refresh_token",
      refresh_token: "seeded-refresh-token",
    });
    // resource must be carried (RFC 8707): after bypassing the SDK's auth(), audience binding is filled in by hand.
    expect(authServer.refreshRequests[0]?.resource).toBe(seeded.mcpUrl);
  });

  it("attempts exactly one refresh for an old record without timestamps", async () => {
    const authServer = await startFakeAuthorizationServer({
      respond: () => ({
        status: 200,
        payload: {
          access_token: "migrated-access-token",
          expires_in: 3600,
          refresh_token: "seeded-refresh-token",
          token_type: "Bearer",
        },
      }),
    });
    const seeded = await seedCredentials({
      authBaseUrl: authServer.baseUrl,
      legacyWithoutTimestamps: true,
      secret: "refresh-migration-secret",
    });
    const provider = createProvider(seeded);

    // A legacy record has no obtained_at/expires_at, so no real expiry can be computed; it is treated as near-expiry and refreshed once.
    await expect(provider.token()).resolves.toBe("migrated-access-token");
    expect(authServer.refreshRequests).toHaveLength(1);

    // After refresh wrote expires_at, later reads must hit the cache directly without refreshing again.
    await expect(provider.token()).resolves.toBe("migrated-access-token");
    await expect(provider.token()).resolves.toBe("migrated-access-token");
    expect(authServer.refreshRequests).toHaveLength(1);
  });

  it("invalidates tokens and demands interactive authorization on invalid_grant", async () => {
    const authServer = await startFakeAuthorizationServer({
      respond: () => ({ status: 400, payload: { error: "invalid_grant" } }),
    });
    const seeded = await seedCredentials({
      authBaseUrl: authServer.baseUrl,
      expiresInSeconds: 10,
      secret: "refresh-invalid-grant-secret",
    });
    const provider = createProvider(seeded);

    await expect(provider.token()).rejects.toMatchObject({
      code: MCP_OAUTH_INTERACTIVE_REQUIRED_ERROR_CODE,
      reason: "invalid_grant",
    });
    // tokens are invalidated by canonical CAS; the client stays as the seed for re-authorization.
    await expect(loadCanonicalCredentials(seeded.credentialStore, seeded.keyPrefix)).resolves
      .toBeUndefined();
    await expect(
      seeded.credentialStore.load(`${seeded.keyPrefix}:tokens`),
    ).resolves.toBeNull();
    await expect(
      seeded.credentialStore.load(`${seeded.keyPrefix}:client_information`),
    ).resolves.toContain("seeded-client");
  });

  it("invalidates client and tokens together on invalid_client", async () => {
    const authServer = await startFakeAuthorizationServer({
      respond: () => ({ status: 401, payload: { error: "invalid_client" } }),
    });
    const seeded = await seedCredentials({
      authBaseUrl: authServer.baseUrl,
      expiresInSeconds: 10,
      secret: "refresh-invalid-client-secret",
    });
    const provider = createProvider(seeded);

    await expect(provider.token()).rejects.toMatchObject({
      code: MCP_OAUTH_INTERACTIVE_REQUIRED_ERROR_CODE,
      reason: "invalid_client",
    });
    // client and token must be dropped as a pair: keeping either half alone would assemble a mismatched identity on the next authorization.
    await expect(loadCanonicalCredentials(seeded.credentialStore, seeded.keyPrefix)).resolves
      .toBeUndefined();
    await expect(seeded.credentialStore.load(`${seeded.keyPrefix}:tokens`)).resolves.toBeNull();
    await expect(
      seeded.credentialStore.load(`${seeded.keyPrefix}:client_information`),
    ).resolves.toBeNull();
  });

  it("reports a configuration error instead of re-authorizing when a static clientId is rejected", async () => {
    const authServer = await startFakeAuthorizationServer({
      respond: () => ({ status: 401, payload: { error: "invalid_client" } }),
    });
    const seeded = await seedCredentials({
      authBaseUrl: authServer.baseUrl,
      expiresInSeconds: 10,
      secret: "refresh-static-client-secret",
    });
    const provider = createMcpOAuthTokenProvider({
      config: { type: "authorization_code", clientId: "configured-client", scope: MCP_SCOPE },
      credentialStore: seeded.credentialStore,
      keyPrefix: seeded.keyPrefix,
      serverName: "refresh-test",
      serverUrl: seeded.mcpUrl,
    });

    // A statically configured client's invalid_client cannot self-heal via interactive authorization: Phase 2 would reuse the same client,
    // and re-authorization would only form a loop.
    await expect(provider.token()).rejects.toMatchObject({
      message: expect.stringContaining("invalid_client"),
    });
    await expect(provider.token()).rejects.not.toMatchObject({
      code: MCP_OAUTH_INTERACTIVE_REQUIRED_ERROR_CODE,
    });
  });

  it("keeps credentials and fails soft on a proactive refresh network error", async () => {
    const authServer = await startFakeAuthorizationServer({
      respond: () => ({ status: 503, payload: { error: "temporarily_unavailable" } }),
    });
    const seeded = await seedCredentials({
      authBaseUrl: authServer.baseUrl,
      expiresInSeconds: 10,
      secret: "refresh-proactive-softfail-secret",
    });
    const provider = createProvider(seeded);

    // proactive: the token has not been rejected by the resource server yet, so the current value is returned to keep requests going; the 401 path keeps the final say.
    await expect(provider.token()).resolves.toBe("seeded-access-token");
    await expect(loadCanonicalCredentials(seeded.credentialStore, seeded.keyPrefix)).resolves
      .toMatchObject({ tokens: { access_token: "seeded-access-token" } });
  });

  it("raises a temporary failure instead of interactive authorization on a reactive refresh network error", async () => {
    const authServer = await startFakeAuthorizationServer({
      respond: () => ({ status: 503, payload: { error: "temporarily_unavailable" } }),
    });
    const seeded = await seedCredentials({
      authBaseUrl: authServer.baseUrl,
      expiresInSeconds: 10,
      secret: "refresh-reactive-softfail-secret",
    });
    const provider = createProvider(seeded);

    // reactive: the current value was just rejected by the resource server, so returning it guarantees a second 401; and a transient AS failure must not be
    // misjudged as needing interactive authorization either. It must be an independent transient error type, with credentials kept.
    await expect(provider.onUnauthorized?.({} as never)).rejects.toMatchObject({
      code: MCP_OAUTH_TEMPORARY_REFRESH_FAILURE_ERROR_CODE,
    });
    await expect(loadCanonicalCredentials(seeded.credentialStore, seeded.keyPrefix)).resolves
      .toMatchObject({ tokens: { refresh_token: "seeded-refresh-token" } });
  });

  it("demands interactive authorization when no refresh token is available", async () => {
    const authServer = await startFakeAuthorizationServer({
      respond: () => ({ status: 200, payload: {} }),
    });
    const directory = await mkdtemp(join(tmpdir(), "zcode-mcp-oauth-no-refresh-"));
    temporaryDirectories.push(directory);
    const credentialStore = createSharedSparkCredentialStore({
      env: { SPARK_CREDENTIAL_SECRET: "refresh-none-secret" },
      filePath: join(directory, "credentials.json"),
    });
    const mcpUrl = `${authServer.baseUrl}/mcp`;
    const oauthConfig = { type: "authorization_code" as const, scope: MCP_SCOPE };
    const keyPrefix = createCredentialKeyPrefix("refresh-test", mcpUrl, oauthConfig);
    await publishCanonicalCredentials(credentialStore, keyPrefix, {
      clientInformation: { client_id: "seeded-client" },
      publishedBy: "seed",
      tokens: { access_token: "only-access-token", token_type: "Bearer" },
    });
    const provider = createMcpOAuthTokenProvider({
      config: oauthConfig,
      credentialStore,
      keyPrefix,
      serverName: "refresh-test",
      serverUrl: mcpUrl,
    });

    // No refresh token: no refresh is faked; the access token carries on until a 401.
    await expect(provider.token()).resolves.toBe("only-access-token");
    expect(authServer.refreshRequests).toHaveLength(0);
    // With no usable refresh token after a 401, only interactive authorization remains.
    await expect(provider.onUnauthorized?.({} as never)).rejects.toMatchObject({
      code: MCP_OAUTH_INTERACTIVE_REQUIRED_ERROR_CODE,
      reason: "no_refresh_token",
    });
  });
});

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.writeHead(statusCode, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of req) body += String(chunk);
  return body;
}

async function closeServer(server: Server): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}
