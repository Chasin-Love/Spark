# Model HTTP Proxy

## Goal

HTTP(S) requests of the model provider must support Spark's explicit proxy configuration, so that the desktop app, the debug app or the user can observe the request URL, host, status and streaming response through a controlled entry.

The same proxy resolution rules must also be reused for `HttpClientPort`, so that non-provider HTTP I/O such as `WebFetch` does not drift into "one goes through the proxy, the other connects directly" behavior with model requests. The internal provider-native `web_search` side request initiated by the `WebSearch` handler still goes through the provider transport, so it keeps following the model request proxy policy.

The same network egress policy must also enter the child process and extension boundaries. For child processes that Spark launches itself, such as `Bash`, background terminals and stdio MCP servers, if they may make network requests, the app/provider runtime should first be isolated, and then the user's shell network variables such as `HTTP_PROXY` / `http_proxy` / `NODE_EXTRA_CA_CERTS` restored at the tool boundary, to avoid these variables accidentally polluting model requests while keeping the network environment of the user's own commands.

The `fetch`, XHR, page resources and embedded browser WebView in the desktop renderer are also Spark's own egress. They must read the policy from the explicit HTTP proxy in the settings page and apply it through Electron `session.setProxy` to `defaultSession` and `persist:forge-embedded-browser` separately; they must not depend on the user's shell environment variables, i.e. they do not inherit `HTTP_PROXY` / `HTTPS_PROXY` / `NODE_EXTRA_CA_CERTS`. When the settings page is left empty, the fallback behavior of the two Sessions differs: `defaultSession` connects directly, converging Spark's own backend and model traffic on the explicit configuration; `persist:forge-embedded-browser` follows the local system proxy, because it carries the user's own browsing and must stay consistent with the sites reachable from the user's local browser. The system proxy reads the OS network settings and not shell environment variables, so it does not conflict with "do not inherit shell environment variables" above.

The remote resource manifest, component archive and progress `HEAD` requests that the Desktop Window Host initiates during SSH/WSL/Docker deployment are also app-managed egress. They must consume the same settings-page proxy, No Proxy and custom CA through a request-scoped transport frozen for the Host lifecycle; relying on bare `globalThis.fetch` or the process-global dispatcher is forbidden. The component archive of `remote-download` is still downloaded by the remote `curl`/`wget` and does not inherit the desktop proxy.

## Config sources and priority

1. Desktop `AppSettings.httpProxy`, filled in explicitly on the settings page and injected when the agent starts.
2. The `network.httpProxy` config, for an explicitly configured unified model proxy.
3. The `SPARK_HTTP_PROXY` environment variable, for explicit injection by the app/debug server/CLI runtime.

Provider/app/general `HttpClientPort` use only the explicit sources above; the `WebFetch`-specific
`HttpClientPort`, when no explicit proxy is hit, can also read the user's standard proxy variables sealed by the runtime into
`SPARK_TOOL_ENV_PASSTHROUGH_JSON` as a fallback. This fallback reads only the sealed copy and does not directly inherit the bare standard environment variables of the current process, in the order
`https_proxy`, `HTTPS_PROXY`, `http_proxy`, `HTTP_PROXY`, `all_proxy`, `ALL_PROXY`, i.e. lowercase first, consistent with the undici read order.

No Proxy sources:

1. Desktop `AppSettings.httpProxyNoProxy`, filled in explicitly on the settings page and injected when the agent starts.
2. The `network.noProxy` config, for the explicitly configured unified model proxy bypass rules.
3. The `SPARK_NO_PROXY` environment variable, for explicit injection by the app/debug server/CLI runtime.

No Proxy applies to all the proxy sources above, and supports the forms `*`, exact host, host:port, `.example.com` and `*.example.com`. Provider/app/general `HttpClientPort` do not read `NO_PROXY` / `no_proxy` from the user's shell, to avoid bypassing the explicit proxy policy; the `WebFetch`-specific `HttpClientPort` reads the runtime's sealed copy only when no explicit proxy is hit, in the order `no_proxy`, `NO_PROXY` with lowercase first. Tool child processes restore the user's own no-proxy environment at the passthrough boundary, and the explicit No Proxy config overrides variables of the same name.

Custom TLS CA sources:

1. The `network.caCertFile` config.
2. Desktop `AppSettings.httpProxyCaCertPath`, filled in explicitly on the settings page.
3. The `SPARK_AGENT_CA_CERT` environment variable, for explicit injection by the app/debug server/CLI runtime.

The runtime-inherited environment filters `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY`, `NODE_EXTRA_CA_CERTS` / `SSL_CERT_FILE` / `REQUESTS_CA_BUNDLE` / `CURL_CA_BUNDLE` / `GIT_SSL_CAINFO` and the package manager proxy/CA variables. Before filtering, these user shell network variables are sealed into Spark's internal `SPARK_TOOL_ENV_PASSTHROUGH_JSON`; this variable does not take part in the proxy resolution of app/provider/general `HttpClientPort`, and is used only as the `WebFetch`-specific fallback, or restored when the tool child process environment is built.

The child process proxy and certificate environment first restores the user's shell network variables, and then the explicit network policy overrides targets of the same kind. If `network.httpProxy`, `AppSettings.httpProxy` or `SPARK_HTTP_PROXY` is hit, the adapter fills in `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and their lowercase forms; if `network.noProxy`, `AppSettings.httpProxyNoProxy` or `SPARK_NO_PROXY` is hit, the adapter fills in `NO_PROXY` and `no_proxy`; if `network.caCertFile`, `AppSettings.httpProxyCaCertPath` or `SPARK_AGENT_CA_CERT` is hit, the adapter fills in `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `CURL_CA_BUNDLE` and `GIT_SSL_CAINFO`, improving consistency across Node, OpenSSL/curl, Python requests and git. A command with `env.base: "empty"` does not restore the user shell passthrough and keeps only the explicit network config and the command-level overlay.

## Behavior

- The proxy resolution logic is implemented uniformly by the adapter and serves both model requests and `HttpClientPort`.
- Only the model HTTP(S) requests initiated by the AI SDK provider are proxied, and the provider `baseURL` is not rewritten.
- Dynamic provider endpoint routing must first resolve the final URL per
  [`provider-endpoint-routing.md`](./provider-endpoint-routing.md), and only then run Proxy/No Proxy
  matching; the config interface itself uses a separate `HttpClientPort` and must not enter routing, to avoid recursion.
- With no proxy config, or when an explicit No Proxy is hit, native `fetch` continues to be used.
- When a proxy is enabled, requests are forwarded uniformly through the adapter-layer fetch, keeping the response stream and avoiding breaking streaming.
- When a custom CA config is hit, the adapter must ensure that the direct HTTPS, HTTPS proxy and HTTP CONNECT paths all use the same extra trust chain.
- Desktop main must apply the Electron network policy independently to `defaultSession` and `persist:forge-embedded-browser` before creating the first window: when the settings page has `httpProxy`, both Sessions use `session.setProxy({ mode: "fixed_servers", proxyRules, proxyBypassRules })`, where `proxyBypassRules` comes from `httpProxyNoProxy`; when empty, `defaultSession` uses `mode: "direct"` and `persist:forge-embedded-browser` uses `mode: "system"`, and the old connection pool is closed after the policy is updated. When empty, `proxyBypassRules` is not sent: bypass rules only make sense for `fixed_servers`, and the exception list of `system` mode is maintained by the OS itself. A failure to apply to either Session must not stop the other from continuing to be configured; a config change only guarantees to take effect at the next app start, and the settings page must prompt the user to restart.
- The Desktop Window Host must inject the proxy-aware transport it hosts as `RemoteAssetNetworkPort` into desktop-attached remote deployments. The manifest, component archive and progress `HEAD` must not fall back to bare `fetch` when the transport is missing or fails; when a standalone server does not inject this port it keeps the original direct-connection contract.
- The custom CA of a Chromium Session does not read `NODE_EXTRA_CA_CERTS`. Only when the settings page has `httpProxyCaCertPath` does the main process read the PEM bundle and, with `setCertificateVerifyProc` of each of the two Sessions, let through certificates whose chain contains that CA; when empty, the Chromium default verification is restored.
- Other dedicated WebView Sessions such as `persist:forge-coding-plan` do not inherit the network policy of the built-in browser. This boundary only fixes the explicit egress config of the renderer and the built-in Browser / Browser Use, and does not add a global switch to ignore certificates, nor let through unconfigured self-signed certificates.
- When the adapter itself sends requests (proxy, custom CA, `WebFetch` public DNS check), its handling of upstream status codes must be consistent with native `fetch`, and **one response must never kill the agent process**: `HttpClientPort` brings back any status code as is, including non-standard codes outside 200-599 (LinkedIn returns `999` to crawlers), which the caller handles as an ordinary non-2xx; statuses with no body such as 204 / 205 / 304 get an empty body. The proxy-aware fetch must return a WHATWG `Response`, which cannot represent a status outside 200-599, so that one request fails with a `TypeError` carrying `code: "SPARK_UNSUPPORTED_HTTP_STATUS"` and `status`, on the same path as network errors. Code that converts a Node response into an upper-layer object must always try/catch inside the `http.request` callback, and on failure destroy the response and reject this one request.
- The `HttpClientPort` response should carry a redacted `egress` summary, containing at least whether a proxy was used, the proxy source, the proxy host, whether `NO_PROXY` was hit, and whether a custom CA was used.
- Before spawning a child process, `ExecutionPort` must build the environment variables from the infrastructure layer: first choose to inherit or use an empty environment and filter the general runtime/proxy/certificate variables, then restore the sealed user tool network environment, then inject the explicit network egress policy, and finally apply the single-run `env.set` / `env.unset` overlay. In this way ordinary commands get the user's shell network config by default, while the explicit network boundary of app/provider and command-level exceptions are kept.
- When `network.httpProxy` or `SPARK_HTTP_PROXY` exists, the child process environment must fill in `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY` and the corresponding lowercase variables; the user's standard proxy variables are not inherited as input to provider/app/general `HttpClientPort`, and may enter the controlled boundary only through the `WebFetch`-specific fallback or the tool passthrough.
- When `network.noProxy` or `SPARK_NO_PROXY` exists, the child process environment must also fill in both the upper and lower case forms; the standard `NO_PROXY` / `no_proxy` are not inherited as input to provider/app/general `HttpClientPort`, but can serve as the `WebFetch`-specific fallback, or be restored as the user tool passthrough.
- The startup environment of a stdio MCP server must go through the same child process network environment constructor; the HTTP/SSE MCP transport must be passed a proxy-aware fetch, and must not rely on Node's global fetch automatically reading the proxy environment.
- core, bootstrap, CLI, TUI and ordinary business adapters must not call `fetch`, `http.request` or `https.request` directly; exceptions are allowed only at the explicit network adapter/provider transport boundary, guarded by an architecture test.

## Boundary

This phase is "converging the default network egress", not an unbypassable system-level firewall. A child process can still delete the proxy environment inside a command, use its own network stack, or reach the network over a non-HTTP protocol. Forcing all network traffic through a unified egress needs an OS sandbox, container network policy or host-firewall-level capability introduced later.

## Cancellation and resource lifetime

Request normalization follows the caller's effective signal (init.signal first, then Request.signal; an explicit null means do not inherit). It must not leave only the subordinate signal generated by a temporary Request: after the Request's controller is garbage-collected, the cancellation of the parent signal may no longer propagate. When the response body has not been fully read, cancellation must still close the connection.

The signal of each request is also passed to the proxy connection establishment layer. While HTTPS CONNECT waits for the response the socket has not yet been handed over to the ClientRequest, and destroying the ClientRequest alone cannot release it. Cancellation must close that socket and must not affect other requests. The regression uses a real local server, covering stream cancellation after GC, cancellation while CONNECT is unanswered, and concurrency isolation.

The end of the response body and the closing of the underlying connection are two independent boundaries. The `ClientRequest` error listener of the proxy-aware fetch is reclaimed with the request object, and must not be removed early on the response or request `close`, nor listen only once: the underlying socket and TLS may forward errors one after another. The HTTP MCP handshake closes the transport immediately after reading a failed response; the cancellation error of the proxy socket may still pass through the TLS socket and come back to the request after the request `close`. This error ends only the current connection and must not become a process-level uncaught exception; while the response body has not ended, the reader must still receive the cancellation error. Model streams are the same: the abort is done uniformly only when the failed attempt ends, at which point the response has been fully read. The regression covers cancellation after HTTPS CONNECT succeeds, cancelling right after the body is read and then continuing to make the next request, the caller cancelling only after the response is read under an ordinary HTTP proxy, and another MCP still being able to call tools after a single MCP handshake fails.

## Test coverage

- `SPARK_HTTP_PROXY` makes model requests go through the local HTTP proxy.
- When `network.noProxy` or `SPARK_NO_PROXY` is hit, model requests bypass the proxy and connect directly upstream.
- `SPARK_HTTP_PROXY` also makes `WebFetch` go through the same proxy; the internal model request of the `WebSearch` handler reuses the provider transport-layer proxy.
- `SPARK_AGENT_CA_CERT` makes `WebFetch` trust the custom CA; the internal model request of the `WebSearch` handler reuses the provider certificate policy.
- `network.httpProxy` or `SPARK_HTTP_PROXY` can be injected into the `ExecutionPort` child process environment, with the upper and lower case proxy variables filled in.
- `network.caCertFile`, `AppSettings.httpProxyCaCertPath` or `SPARK_AGENT_CA_CERT` can be filled into the common variables of Node, curl, git and Python requests.
- After a restart, the desktop settings page `httpProxy` can be applied to both Electron `defaultSession` and `persist:forge-embedded-browser`, so renderer and built-in Browser / Browser Use traffic goes through the explicit proxy; when empty, `defaultSession` connects directly and `persist:forge-embedded-browser` follows the system proxy, keeping the built-in browser consistent with the sites reachable from the user's local browser.
- After a restart, the desktop settings page `httpProxyNoProxy` can be applied to the `proxyBypassRules` of both target Sessions, and injected into the agent's `SPARK_NO_PROXY` / `NO_PROXY` / `no_proxy`.
- After a restart, the desktop settings page `httpProxyCaCertPath` can be injected into the agent's `NODE_EXTRA_CA_CERTS`, and make both target Sessions trust TLS certificates issued by that CA; other dedicated WebView Sessions are not affected.
- The desktop settings page `httpProxy`, `httpProxyNoProxy` and `httpProxyCaCertPath` can control the Window Host's remote resource manifest, component archive and progress `HEAD` requests; when the explicit proxy fails there must be no direct-connection request.
- When applying the `defaultSession` network policy fails, `persist:forge-embedded-browser` still continues to be configured; and the reverse likewise, with diagnosable logs recorded by Session name.
- The standard proxy/certificate variables in the user's shell do not directly enter model requests, the app runtime or `WebFetch`; `WebFetch` reads only the standard proxy/no-proxy fallback sealed in `SPARK_TOOL_ENV_PASSTHROUGH_JSON`. They are also restored through that sealed variable into inherited tool/MCP/Bash child processes. A command-level env overlay can still explicitly override or delete them.
- A stdio MCP server can inherit the unified network environment, and the HTTP/SSE MCP transport gets a proxy-aware fetch.
- When going through a proxy and upstream returns `999` / `204` / `304`: `HttpClientPort` brings back the original status code (the body of 204 / 304 is empty); the proxy-aware fetch returns an empty-body `Response` for 204 / 304 and fails with `SPARK_UNSUPPORTED_HTTP_STATUS` for `999`; neither produces an uncaughtException (`packages/adapters/tests/http-response-status.test.ts`).
- An architecture test scans the in-process source to prevent newly added direct HTTP egress from bypassing the unified network boundary.
