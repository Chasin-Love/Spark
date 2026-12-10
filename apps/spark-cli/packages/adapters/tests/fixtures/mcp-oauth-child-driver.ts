/**
 * Child-process driver for cross-process E2E.
 *
 * Launched by tests/mcp-oauth-cross-process.e2e.test.ts with tsx as a real OS process: real file locks,
 * real credential files and real network requests all happen in the child process; the main process only hosts the fake server and asserts.
 * This is exactly the production incident shape - the race happens between multiple CLI processes; same-process tests cannot cover it.
 *
 * Protocol: argv[2] is the JSON config; on finish, print one JSON result line to stdout; exit 1 on failure.
 */
import { createSharedSparkCredentialStore } from "../../src/auth/shared-credentials.js";
import { createMcpAdapter } from "../../src/mcp/index.js";
import { createMcpOAuthTokenProvider } from "../../src/mcp/oauth-provider.js";

interface DriverConfig {
  autoDrive?: boolean;
  credentialsPath: string;
  keyPrefix?: string;
  mcpUrl: string;
  mode: "refresh-race" | "authorize";
  secret: string;
  serverName?: string;
}

async function main(): Promise<void> {
  const config = JSON.parse(process.argv[2] ?? "{}") as DriverConfig;
  const credentialStore = createSharedSparkCredentialStore({
    env: { SPARK_CREDENTIAL_SECRET: config.secret },
    filePath: config.credentialsPath,
  });

  if (config.mode === "refresh-race") {
    // Directly drives the Phase 1 provider: the single-flight semantics of concurrent near-expiry refresh do not depend on transport.
    const provider = createMcpOAuthTokenProvider({
      config: { type: "authorization_code", scope: "mcp:tools" },
      credentialStore,
      keyPrefix: config.keyPrefix ?? "",
      serverName: "cross-process",
      serverUrl: config.mcpUrl,
    });
    const token = await provider.token();
    process.stdout.write(JSON.stringify({ token }));
    return;
  }

  // authorize mode: full connect. The leader reaches openAuthorizationUrl (with autoDrive it completes
  // the browser action automatically); the follower only receives onAuthorizationRequired and must never drive the authorization URL again.
  const authorizationUrls: string[] = [];
  const adapter = createMcpAdapter({
    mcpOAuth: {
      credentialStore,
      ...(config.autoDrive
        ? {
            openAuthorizationUrl: async ({ authorizationUrl }) => {
              authorizationUrls.push(authorizationUrl);
              const response = await fetch(authorizationUrl, { redirect: "manual" });
              const location = response.headers.get("location");
              if (location) await fetch(location);
            },
          }
        : {}),
      onAuthorizationRequired: () => undefined,
    },
  });
  try {
    const status = await adapter.connectServer(config.serverName ?? "cross-process", {
      type: "http",
      url: config.mcpUrl,
      oauth: { type: "authorization_code", scope: "mcp:tools" },
    });
    process.stdout.write(JSON.stringify({ authorizationUrls, status }));
  } finally {
    await adapter.close();
  }
}

void main().then(
  () => undefined,
  (error: unknown) => {
    process.stderr.write(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exit(1);
  },
);
