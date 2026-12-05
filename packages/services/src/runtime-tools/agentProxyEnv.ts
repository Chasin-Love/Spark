import {
  SPARK_AGENT_CA_CERT_ENV_KEY,
  SPARK_HTTP_PROXY_ENV_KEY,
  SPARK_NO_PROXY_ENV_KEY,
  SPARK_WORKSPACE_IDENTITY_ENV,
} from "@spark/shared";

// Translates the settings page's HTTP proxy, No Proxy and custom CA into an environment variable patch for the agent child process.
// The agent is a child process that inherits the host process.env; here the proxy and certificate are injected at spawn time, so it takes effect "the next time the agent starts".
//
// Proxy: set the uppercase standard trio to guarantee the settings page takes priority over inherited shell variables of the same name (the model registry matches uppercase first, in the order HTTPS_PROXY ->
// HTTP_PROXY -> ...); also set SPARK_HTTP_PROXY so that the Bash tool child process gets the highest priority through subprocess-env.
//
// No Proxy: accept only the bypass rules explicitly filled in on the settings page. Also set SPARK_NO_PROXY so the provider/http adapter
// can reuse the same rules without reading the user's shell NO_PROXY.
//
// Custom certificate: accept only the PEM path explicitly filled in on the settings page. Inject NODE_EXTRA_CA_CERTS so the agent (including model provider requests)
// trusts it at Node startup, and use SPARK_AGENT_CA_CERT to give the adapter and tool child processes the cross-runtime CA variable as well.

const PROXY_ENV_KEYS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  SPARK_HTTP_PROXY_ENV_KEY,
] as const;
const NO_PROXY_ENV_KEYS = ["NO_PROXY", "no_proxy", SPARK_NO_PROXY_ENV_KEY] as const;

export function buildAgentProxyEnv(httpProxy: string | undefined): Record<string, string> {
  const normalized = normalizeProxyValue(httpProxy);
  if (!normalized) {
    return {};
  }
  const env: Record<string, string> = {};
  for (const key of PROXY_ENV_KEYS) {
    env[key] = normalized;
  }
  return env;
}

export function buildAgentCaCertEnv(caCertPath: string | undefined): Record<string, string> {
  const trimmed = caCertPath?.trim();
  if (!trimmed) {
    return {};
  }
  return {
    // NODE_EXTRA_CA_CERTS must exist before the Node process starts; SPARK_AGENT_CA_CERT is for runtime config,
    // provider fetch and tool child processes, to avoid losing the certificate path the app injected explicitly after the standard CA environment is sanitized.
    NODE_EXTRA_CA_CERTS: trimmed,
    [SPARK_AGENT_CA_CERT_ENV_KEY]: trimmed,
  };
}

export function buildAgentNoProxyEnv(noProxy: string | undefined): Record<string, string> {
  const normalized = normalizeNoProxyValue(noProxy);
  if (!normalized) {
    return {};
  }
  const env: Record<string, string> = {};
  for (const key of NO_PROXY_ENV_KEYS) {
    env[key] = normalized;
  }
  return env;
}

/**
 * The runtime env patch resolved once when the agent is spawned: proxy + No Proxy + custom CA.
 * These values all come only from the explicit AppSettings config; the standard proxy/certificate variables in the user's shell have already been sanitized upstream.
 */
export function buildAgentRuntimeEnv(input: {
  httpProxy: string | undefined;
  noProxy?: string | undefined;
  caCertPath?: string | undefined;
}): Record<string, string> {
  const proxyEnv = buildAgentProxyEnv(input.httpProxy);
  return {
    ...proxyEnv,
    ...buildAgentNoProxyEnv(input.noProxy),
    ...buildAgentCaCertEnv(input.caCertPath),
  };
}

/**
 * Passes the **authoritative Spark API origin** the host has already resolved down to the agent child process.
 *
 * Both sides' official MCP trust judgments share the same implementation from `@spark/shared`, but the **input**
 * used to diverge -- the host used `resolveRuntimeSparkEndpointOrigin(env, { overrideOrigin: settings
 * .zcodeEndpointOrigin })`, the agent had only `resolveRuntimeSparkEndpointOrigin(env)`, and the settings
 * override was never passed down to the child process. When `SPARK_ENV=test` and the user configured a custom endpoint on the settings page, the origins computed on the two sides
 * necessarily differed, the official MCP of either origin would be rejected fail-closed by one side, and the log looked very much like
 * a misconfigured plugin url. A single-source implementation cannot save diverging inputs, so the input must be unified too.
 *
 * Why inject `SPARK_BASE_URL` instead of just adding a parameter to the trust judgment: on the agent side there are 4 call sites of
 * `resolveRuntimeSparkEndpointOrigin` (trust judgment, the provider routing source header, model-config,
 * auth-login), and they all read the same env, so one injection aligns all of them; fixing only the trust judgment would leave the divergence at the other 3.
 *
 * Idempotence: what is passed in is the final value the host has **already resolved**. The agent inherits the host's process.env, and its env-derived
 * result already equals the host's env-derived result; adding the override on top gives the value here; under production the host ignores the
 * override, and the injected value equals the env-derived value, so behavior is unchanged.
 *
 * Timeliness: the same semantics as proxy/CA -- read at spawn time, taking effect "the next time the agent starts". When settings are changed mid-session the host updates immediately,
 * the agent still has the old value until the agent restarts and realigns; the inconsistency in the meantime only fails closed, and does not amount to letting anything through.
 */
export function buildAgentEndpointOriginEnv(
  endpointOrigin: string | undefined,
): Record<string, string> {
  const trimmed = endpointOrigin?.trim();
  if (!trimmed) {
    return {};
  }
  // SPARK_BASE_URL is the highest-priority key from which resolveRuntimeSparkEndpointOrigin reads envBaseOrigin,
  // so it can also override the inherited SPARK_ENDPOINT_ORIGIN.
  return { SPARK_BASE_URL: trimmed };
}

/** Injects the remote workspace identity known to the Host into the corresponding Agent; a local workspace keeps the path fallback. */
export function buildAgentWorkspaceIdentityEnv(
  workspaceIdentity: string | undefined,
): Record<string, string> {
  const trimmed = workspaceIdentity?.trim();
  return trimmed ? { [SPARK_WORKSPACE_IDENTITY_ENV]: trimmed } : {};
}

function normalizeProxyValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }
  // A value that already carries a scheme (http://, socks5:// etc.) is kept as is; a bare host:port gets http:// prepended.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `http://${trimmed}`;
}

function normalizeNoProxyValue(value: string | undefined): string | undefined {
  const tokens = value
    ?.split(",")
    .map((token) => token.trim())
    .filter(Boolean);
  return tokens && tokens.length > 0 ? tokens.join(",") : undefined;
}
