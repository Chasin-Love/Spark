// E2E extension fixture (docs/plugins/extension-host.md sections 12.1, 18.1 H3): pure JS, no build needed.
// On activation, records whether network-related environment variables exist (only whether, not their values), then requests an https address with the global fetch:
// the hostname is .invalid, unresolvable without a proxy; through the E2E capture proxy the proxy returns a fixed response.
// Without a custom CA the proxy's certificate is untrusted and the request fails with a TLS error. Every extension process start (extension reload) requests it again.
const TARGET = "https://gitlab.e2e.example.invalid/api/v4/version";
const KEYS = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
];
const FETCH_LIMIT_MS = 20_000;

function errorCode(error) {
  const cause = error?.cause;
  return (
    cause?.code ?? cause?.cause?.code ?? error?.code ?? cause?.name ?? error?.name ?? "unknown"
  );
}

async function probe(ctx) {
  try {
    // Only the test fixture's fallback: gives the log a conclusion when the request hangs.
    const response = await fetch(TARGET, { signal: AbortSignal.timeout(FETCH_LIMIT_MS) });
    const body = await response.text();
    ctx.log.info(`E2E_NETWORK_FETCH ok status=${response.status} body=${body.slice(0, 80)}`);
  } catch (error) {
    ctx.log.info(`E2E_NETWORK_FETCH error code=${errorCode(error)}`);
  }
}

export function activate(ctx) {
  const env = KEYS.map((key) => `${key}=${typeof process.env[key] === "string" ? "set" : "unset"}`);
  ctx.log.info(`E2E_NETWORK_ENV ${env.join(" ")}`);
  // Do not let activation wait on the network (activation has a 10-second budget).
  void probe(ctx);
}

export function deactivate() {}
