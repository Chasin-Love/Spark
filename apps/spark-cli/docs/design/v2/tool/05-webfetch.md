# WebFetch Tool

## Positioning

`WebFetch` fetches URL content, converts it to markdown, and uses a small model to extract a result according to the prompt.

The first Spark v2 implementation follows the L2 runtime contract in this document: the tool itself only expresses the intent of "fetch and extract web page content"; the actual HTTP I/O, permission checks, caching, artifact writes and secondary model calls must all go through an explicit port or service.

Implementation status (2026-05-08): the L2a main line has landed. `packages/contracts/src/tools/webfetch.ts` defines the runtime and provider JSON schema, and `packages/core/src/tool/handlers/webfetch*.ts` implements URL normalization, host shape validation, `HttpClientPort` GET, manual safe redirect, HTML/text extraction, an in-memory fetch cache, lite model prompt handling, result budget and network status events. The permission layer matches WebFetch project rules by `domain:<hostname>` first through `packages/core/src/permission/service.ts`. Not yet landed: a cross-session persistent cache, robots/meta policy, and real binary artifact saving; non-text-like content currently returns a structured failure.

Implementation status (2026-06-28, provider-visible convention): `WebFetch` normalizes a user-supplied `http:` URL to `https:` before fetching; an `https:` URL keeps its protocol. The `url` in the tool result keeps the user's original input, and `finalUrl` is the URL actually requested. Safety constraints stay with host shape validation, permission rules, manual redirect validation and the proxy/audit chain.

Implementation status (2026-07-07, correction): the `WebFetch` main path no longer runs the external `domain_info` / WebFetchPreflight pre-check. Calling a third-party domain safety service used to make a target URL that was otherwise reachable fail before the real fetch whenever an enterprise network, proxy or security policy blocked that service. The contract is now: the boundary is carried by the URL runtime schema, user/project `domain:<hostname>` permission rules, the single `HttpClientPort` network entry, manual safe redirect, egress proxy responses and network event audit; the handler no longer depends on an external domain verdict service before the target request.

Implementation status (2026-07-08, security boundary adjustment): Spark's `WebFetch` requests are sent from the machine where the agent runtime runs, and are not forced through a remote WebFetch proxy. With the external `domain_info` removed, only local/private target blocking at the URL literal level remains: ordinary domain names get no local DNS lookup preflight, so a public target does not fail before the real fetch because of slow local DNS or enterprise resolution policy; literal IPs and local targets such as `.localhost` are still blocked before entering `HttpClientPort`. IP parsing and basic range checks reuse `ipaddr.js`, and Spark keeps only the WebFetch-specific public policy, IPv4-mapped IPv6, DNS64 `64:ff9b::/96` unwrapping, `198.18.0.0/15`, `64:ff9b:1::/48`, `100::/64`, `2001:2::/48`, `2001:10::/28`, `2001:20::/28` and similar URL literal safety coverage. This guard cannot be bypassed by `network.noProxy` / `NO_PROXY`.

## Input contract

The `WebFetch` input is a strict object:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `url` | `string` | Yes | A complete valid URL |
| `prompt` | `string` | Yes | The extraction or analysis instruction to run on the fetched content |

Design requirements:

- The URL must be parseable by the standard `URL`.
- Only `http:` and `https:` are supported; `http:` is normalized to `https:` before permission and network requests, and `https:` keeps its protocol.
- Maximum URL length is 2000 characters.
- The URL must not carry a username/password, so credentials do not enter logs, permission rules or model context.
- The host must first meet the public domain shape: the hostname has at least two segments separated by `.`. This rule rejects
  single-label hosts such as `localhost`.
- Before every real GET, a URL literal egress guard must run: it rejects `.localhost`, loopback,
  link-local, private, carrier-grade NAT, multicast, unspecified, broadcast, reserved and other
  non-public literal IPs. Ordinary domain names no longer get a local DNS resolve preflight; IP parse/range uses
  `ipaddr.js`, and IPv4-mapped IPv6 and DNS64 `64:ff9b::/96` are unwrapped and then reuse the IPv4 public
  policy；`198.18.0.0/15`、`64:ff9b:1::/48`、`100::/64`、`2001:2::/48`、
  ranges such as `2001:10::/28` and `2001:20::/28` that the library marks as unicast but that should not be
  accessed by WebFetch stay blocked by the Spark policy.
- The prompt must not be empty, maximum 8000 characters.
- The prompt describes the information to extract and cannot replace permission.
- If an MCP provides an authenticated web fetch, prefer the MCP tool.
- For GitHub URLs, prefer the `gh` CLI, since authentication and structured APIs may be needed.

## Prompt constraints

Spark gives `WebFetch` the full tool prompt semantics, not just a one-line
"Fetch a URL" for the model. The provider-visible tool description should consist of a short `description` plus
`modelInstructions`, and after projection must express at least:

- It must warn explicitly: `WebFetch WILL FAIL` for authenticated or private URLs; before use, judge whether the URL points to
  an authenticated service such as Google Docs, Confluence, Jira or GitHub, and prefer finding a dedicated
  MCP tool。
- `WebFetch` fetches the given URL, converts HTML to markdown, then uses a small, fast model, guided by `prompt`, to
  process the page content, and returns the model's answer about the page content.
- Use it when web content needs to be retrieved and analyzed; the input is a URL and a prompt, and `prompt` should describe the information to
  extract or analyze from the page.
- If an MCP provides a web fetch tool, prefer the MCP version, since it may have fewer restrictions or authentication ability.
- The URL must be a complete valid URL; `http:` is first normalized to `https:` per the provider-visible convention and then fetched, and `https:` keeps its protocol.
- State that hostnames without a `.`, such as `localhost`, will fail; for local services use curl through Bash (consistent with the host shape validation above).
- The tool is read-only and modifies no file, but it performs a network GET and may write a session artifact/cache.
- Large content may be summarized; results for the same URL enter a self-cleaning 15-minute, 50 MB memory cache, so repeat visits are faster.
- Spark only automatically follows safe redirects at the same host/`www.` level; a cross-host redirect does not automatically fetch the new host,
  the error message must carry the redirect URL, and the model may re-issue the request with the new URL only when user intent and permissions allow.
- For GitHub URLs, prefer the `gh` CLI / GitHub API, for example `gh pr view`, `gh issue view`, `gh api`,
  because they are usually better suited to authentication, PRs, issues and structured data reads.

## Output contract

Output:

| Field | Type | Description |
| --- | --- | --- |
| `bytes` | `number` | Size of the fetched content |
| `code` | `number` | HTTP status code |
| `codeText` | `string` | HTTP status text |
| `result` | `string` | Result after prompt processing |
| `durationMs` | `number` | Time spent fetching and processing |
| `url` | `string` | Original request URL |

Spark output structure:

| Field | Type | Description |
| --- | --- | --- |
| `url` | `string` | Original request URL |
| `finalUrl` | `string` | The URL actually fetched, including the location after safe redirects |
| `status` | `number` | HTTP status code |
| `statusText` | `string` | HTTP status text |
| `contentType` | `string` | Response content type |
| `bytes` | `number` | Raw response size in bytes |
| `durationMs` | `number` | Total time spent |
| `result` | `string` | Result after prompt processing |
| `cacheHit` | `boolean` | Whether the fetch cache was hit |
| `redirects` | `array` | The chain of accepted safe redirects |
| `artifactUri` | `string?` | Artifact reference when the raw markdown/text content was written to disk |
| `artifactPath` | `string?` | Local artifact path returned by the adapter, used only for internal/UI tracing and not required to be model-visible |
| `truncated` | `boolean` | Whether the input to the secondary model or the model-visible result was truncated by the budget |

The model-visible result returns only `result`; the full structure goes into the tool result event and the internal output.

## Behavior semantics

The target core flow is as follows; items marked "later" are not part of the current L2a implementation:

1. Validate the URL.
2. Keep the URL's explicit protocol and port, and do not automatically rewrite HTTP to HTTPS before the request.
3. Check the 15-minute URL content cache.
4. Send a GET request, with a user agent, a content length limit and a 3-minute timeout.
5. Convert HTML to markdown; non-HTML is handled as original text.
6. Later: write binary content to disk as well and hint the saved path at the end of the result; for now non-text-like content fails directly.
7. Call the small model to process the prompt for non-preauthorized or large content.
8. Later: preauthorized markdown of small length may be returned directly; for now the lite model is always called to run the prompt.
9. Cache the fetch result.

Resource limits:

- Maximum URL length 2000.
- Maximum HTTP response 10 MB.
- Main fetch timeout 3 minutes.
- Maximum 10 same-host redirects.
- At most 100000 characters of markdown before it goes to the secondary model.
- URL cache TTL 15 minutes, total size 50 MB.

The first Spark implementation uses a gradual landing strategy. The current code already covers the L2a main line, but L2b is still future work:

- L2a implemented: URL length and prompt length schema, URL parsing, HTTP->HTTPS normalization, host shape validation, WebFetch URL literal egress guard, domain permission rule, `HttpClientPort` GET, manual redirect safety, HTML/text extraction, 10 MB response limit, 15-minute/50 MB memory cache, lite model prompt, result budget, artifact write interface, large content truncation, trace propagation and `network_request_status` events.
- L2b to implement: binary artifact, cross-session persistent cache, robots/meta policy, more complete HTML cleaning, and finer-grained path-level network permission rules.

## Redirect policy

WebFetch does not follow cross-host redirects unconditionally:

- The protocol must be the same.
- The port must be the same.
- The redirect URL must not carry a username/password.
- The host may only add or remove `www.`, or stay the same host.
- Any other redirect returns a special result that asks the model to call `WebFetch` again with the new URL.

This prevents an open redirect on a trusted domain from being used to bypass user authorization.

## Permission model

`WebFetch` is read-only and concurrency-safe, but has network side effects.

The permission rule content is `domain:<hostname>`, where hostname must be normalized to lowercase with the trailing dot removed:

- A preauthorized host/path can be allowed directly.
- An explicit deny is denied directly.
- An explicit ask goes to ask.
- An explicit allow is allowed directly.
- With no rule the default is ask, and adding an allow rule in local settings is suggested.

Preauthorized domains apply only to WebFetch GET requests and should not be shared with sandbox network permission. Spark should write this into `NetworkPermissionPolicy`, so a GET preauthorization does not grow into arbitrary network access.

When handling `WebFetch`, `PermissionService` should use `domain:<hostname>` as the rule subject, not the full URL. When the user clicks "always allow", it is suggested to save `domain:<hostname>` and not a URL with path/query, unless path-level rules are introduced later.

## Security and copyright constraints

The secondary model prompt has extra constraints for non-preauthorized domains:

- Answer only from the page content.
- Exact quotes have a length limit.
- Do not reproduce song lyrics.
- Do not output legal self-assessments.

If Spark supports WebFetch summaries, it should also put the copyright and quoting limits in `WebFetchProcessingPolicy`, not scatter them in prompt strings.

## Validation and errors

Key failure paths:

- The URL is invalid.
- The URL is too long.
- The URL carries a username/password.
- The host is not in a publicly resolvable shape.
- egress blocked。
- redirect missing Location。
- Too many redirects.
- Content length exceeds the limit.
- fetch timeout。
- The secondary model is cancelled or fails.

Errors need to keep structured fields such as domain, URL, HTTP code and whether egress was blocked.

## Spark design conclusions

`WebFetch` should be split into:

- `WebFetchTool`: schema, permission entry, result serialization.
- `HttpClientPort`: the single network entry, with timeout, proxy, certificate, retry and audit.
- `NetworkPermissionPolicy`: domain rule, preapproved list, redirect safety and public egress safety; it does not depend on a pre-check by an external domain safety service.
- `ContentExtractionService`：HTML to markdown、binary persist、content budget。
- `ModelSummarizationPort`: the secondary model call, constrained by cancellation and token/cost observation.
- `FetchCache`: a cache with TTL and a size budget.

### `HttpClientPort`

`HttpClientPort` is the base contract for all non-provider HTTP I/O. The first WebFetch version only needs GET, but the port design must be able to support later convergence of remote config, telemetry and MCP HTTP transport.

Network environment requirements for the `WebFetch`-specific `HttpClientPort`:

- An explicit `network.httpProxy` setting takes priority.
- When not set explicitly, read `SPARK_HTTP_PROXY` first; then the user's standard proxy variables that the runtime has sealed into
  `SPARK_TOOL_ENV_PASSTHROUGH_JSON`. Do not directly inherit the
  bare `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` of the current process, because runtime initialization clears these variables first,
  and restores them only at an explicit tool/network boundary.
  The proxy variables sealed by the runtime are read lowercase first (the same order undici reads them):
  `https_proxy`、`HTTPS_PROXY`、`http_proxy`、`HTTP_PROXY`、`all_proxy`、`ALL_PROXY`。
- `network.noProxy` must also take effect for WebFetch; `SPARK_NO_PROXY` and the runtime-sealed
  `no_proxy` / `NO_PROXY` can serve as a fallback, lowercase first. The runtime-sealed `no_proxy`
  takes part only in the WebFetch fallback and does not bypass an explicit `network.httpProxy` / `SPARK_HTTP_PROXY`.
  Bare standard environment variables are not used as inherited input.
- Custom CA supports at least `network.caCertFile` and `SPARK_AGENT_CA_CERT`; standard CA variables are derived by the runtime only for controlled child processes.
- WebFetch itself must not re-parse these environment variables; it must fully reuse the unified parsing logic of `HttpClientPort`.
- WebFetch uses the ordinary HTTP total request timeout through `HttpClientPort`, default 60000ms; this timeout does not apply to long streaming requests such as provider SSE.
- A WebFetch request must run the URL literal egress policy in the tool handler layer before entering `HttpClientPort`.
  Fix reason: Spark WebFetch is not forced through a remote WebFetch proxy;
  after the external `domain_info` was removed, relying only on the ordinary HTTP proxy / noProxy would let a model-driven GET reach
  local services, cloud metadata endpoints or intranet addresses on the machine where the agent runtime runs. The current policy does not do a local DNS lookup for ordinary
  domain names for now, and only blocks local/private targets that appear directly in the URL.
- The URL literal egress guard must take effect before proxy/noProxy resolution and must not be bypassed by settings such as `NO_PROXY=127.0.0.1`.

Request fields:

- `url`: the complete URL.
- `method`: fixed to `GET` in the first WebFetch version.
- `headers`: passed in by the tool/service; the adapter appends the trace header.
- `timeoutMs`: the outer timeout, trimmed jointly by the tool contract and the input.
- `maxResponseBytes`: the hard upper limit on the response body.
- `redirect`: `manual` or `follow`; WebFetch uses `manual` and the tool service judges same-host safe redirects.
- `trace`: must carry the same `traceId`.

Response fields:

- `url`、`status`、`statusText`、`headers`、`body`、`bytes`、`durationMs`。
- `bodyTruncated` may appear only in an explicit preview request; a formal WebFetch fetch that exceeds the limit should throw a structured error and must not truncate silently.

Covered tests:

- `packages/core/tests/webfetch-tool.test.ts` covers normalizing an explicit HTTP URL to HTTPS, handing HTML to the lite model after converting it to markdown, the model-visible result returning only `result`, a memory cache hit still processing with the new prompt, rejecting literal local/private IPs, rejecting `.localhost`, ordinary domain names not triggering a DNS preflight, rejecting DNS64-mapped private literals, allowing public IP literals, rejecting the special ranges `198.18.0.0/15` / `64:ff9b:1::/48` / `100::/64` / `2001:2::/48` / `2001:10::/28` / `2001:20::/28`, rejecting a cross-host redirect, rejecting a single-label host, and the network pending/complete/error status events.
- `packages/core/tests/permission-service.test.ts` covers a WebFetch project rule matching by the normalized `domain:<hostname>`, and a domain deny overriding a full-URL allow.
- `packages/core/tests/tool-contracts.test.ts` covers the WebFetch tool contract being declared `sideEffectScope: network` and needing approval.
- `packages/adapters/tests/http.test.ts` covers the `HttpClientPort` trace header, `SPARK_HTTP_PROXY`, the runtime-sealed proxy, `network.noProxy`, `SPARK_AGENT_CA_CERT`, filtering of standard proxy/certificate variables, the response size limit and unsupported protocol; `packages/adapters/tests/http-response-status.test.ts` covers an upstream `999` / `204` / `304` returned through the proxy being passed back as is, without killing the process.
- `packages/desktop/test/e2e/conversation-session/tools/conversation-session-webfetch.test.ts`
  The desktop session `WebFetch` success round-trip case is kept, but it is currently in `manual-review/pending` and cannot count as formal automatic coverage.
  The fixture is still at `packages/desktop/test/e2e/fixtures/cases/conversation-session/conversation-session-webfetch.json`.

Remaining test focus:

- domain rule allow/deny/ask。
- Binary content written to disk.
- Large content truncation.
- abort signal。
- A preauthorized domain not spreading to sandbox network permission.
- Structured error fields for blocked egress.
