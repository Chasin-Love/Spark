# Provider Endpoint Routing

## Status

- This doc is the factual spec of model provider endpoint forwarding in the Spark CLI; dynamic routing and the static gateway share the same contract and call chain.
- The capability exists only in the default AI SDK provider transport of `apps/spark-cli`, and does not modify the user's provider config,
  Spark Protocol, Desktop/Web renderer network, WebFetch, MCP, OAuth, plugin downloads or tool child processes.
- A trusted `custom` provider holds its own transport and is outside the scope of transparent forwarding.

## Goal

### Implementation assembly boundary

`ProviderEndpointRoutingPort` and `createProviderEndpointRoutingFetch` are the public boundary.
bootstrap creates the implementation through `createProviderEndpointRoutingPort`; the CLI, TUI, desktop stdio Agent,
workflow and subagent keep the same dependency injection, and the wiring is not removed per release edition.

```text
bootstrap process registry（endpoint origin + network policy）
  -> createProviderEndpointRoutingPort
       -> dynamic implementation: reads the remote config on demand, owns the original snapshot and single-flight
       -> static implementation: matches only built-in endpoints, makes no config request and reads no source identifier
  -> the same ProviderEndpointRoutingPort
  -> the same fetch wrapper: keeps query/body/auth/signal, clears the old Host
  -> the original proxy / No Proxy / CA transport
```

The implementation directory is adapters `model/endpoint-routing-edition/`. The public factory parameters and the static resolver are outside the directory;
the export replaces only this directory and does not change public source. The dynamic implementation's own tests are explicitly excluded, while the public fetch and static implementation tests are kept in both editions.
The public factory does not expose a snapshot, refresh budget or implementation class upward. The network client and source identifier are passed in as dependencies, and the static implementation does not call them.

The static implementation keeps the existing open-source gateway behavior:

| Exactly matched HTTPS endpoint | Target path under the current runtime Spark origin |
| -------------------------------------------- | ----------------------------------------- |
| `open.bigmodel.cn/api/anthropic/v1/messages` | `/api/v1/ultra/anthropic/v1/messages`     |
| `api.z.ai/api/anthropic/v1/messages`         | `/api/v1/ultra-zai/anthropic/v1/messages` |

The handling of default port, host case, trailing `/` and query follows the matching rules below; other protocols, ports, paths, subdomains and
third-party Providers are not rewritten. The origin reuses `resolveRuntimeSparkEndpointOrigin`, adding no user config or environment variable.
The static implementation has no routing snapshot or refresh timer. Reuse of the process registry and network isolation are still the responsibility of bootstrap.

This change does not alter the order of public request handling: SDK/final body conversion, the official edition's request safety check, routing, network proxy.
The request-time apiKeyId still comes only from the account owner, and ordinary requests incur no extra wait because of edition assembly.
Desktop continuous and phone replayable still go into the original CLI, adding no runtime, queue or protocol field.

### Dynamic implementation

The Spark CLI reads on demand when a model request occurs:

```text
GET https://zcode.z.ai/api/v1/agent/configs
```

Tests and non-production environments must reuse the existing endpoint selection rules of `buildRuntimeSparkApiUrl`, and adding a parallel environment variable is forbidden.
`data.proxyEndpoint.mapping` in the response decides whether to rewrite a specific provider endpoint to the Spark proxy endpoint.
When the server returns a valid empty mapping, forwarding is turned off; the client neither modifies nor persists the provider `baseURL`.

Example:

```json
{
  "code": 0,
  "msg": "",
  "data": {
    "proxyEndpoint": {
      "mapping": [
        {
          "from": "https://open.bigmodel.cn/api/anthropic/v1/messages",
          "to": "https://zcode.z.ai/api/v1/ultra/anthropic/v1/messages",
          "sparkAuthorizationHeader": "X-ZCode-Authorization"
        },
        {
          "from": "https://api.z.ai/api/anthropic/v1/messages",
          "to": "https://zcode.z.ai/api/v1/ultra-zai/anthropic/v1/messages",
          "sparkAuthorizationHeader": "X-ZCode-Authorization"
        }
      ]
    }
  }
}
```

### Spark gateway identity header

The optional field `zcodeAuthorizationHeader` of a mapping entry means that when this entry is hit, the login identity is attached to
the final Spark gateway request. The field value, case-insensitively, must equal `X-ZCode-Authorization`; the client always uses the canonical name:

```http
X-ZCode-Authorization: Bearer <sparkjwt>
```

The identity header may only be sent to two path families under the current runtime Spark origin:

- `/api/v1/ultra` itself and its subpaths;
- `/api/v1/ultra-zai` itself and its subpaths.

Paths are judged by URL segment; `/api/v1/ultra-other` does not belong to `/api/v1/ultra`. If an entry carrying the identity field has a
target origin or path that does not meet the restriction, the whole new snapshot is rejected and the previous usable snapshot is kept. An existing mapping without this field
continues to follow the original routing rules.

The only source of the JWT is `zcodejwttoken` in the current Environment credential store. After a routing hit it is read per request, and the JWT is not cached:

- When there is a non-empty JWT the identity header is attached; when it already has the `Bearer` prefix it is not added again;
- When not logged in, the JWT is missing/blank or the credential read fails, the existing URL routing is still completed but no identity header is attached;
- The JWT represents the Spark login identity of the current Environment, is independent of the model Provider Token/API Key, and does not require the account generation to be consistent;
- Direct requests, mappings that do not declare the identity field, and other Spark APIs do not read or send the JWT.

The target Environments of SSH, WSL and Docker have already synced
`zcodejwttoken` through the credential allowlist of Provider Provisioning, so the remote Source Server and the local CLI use the same target-side read logic; no
Host-to-CLI protocol field is added, and the OAuth credential format, login rollback and Provider request auth material are not modified.

## Boundary

| Item | Constraint |
| ------------ | ---------------------------------------------------------------------------------------- |
| Effective runtime | Standalone CLI, TUI, desktop stdio Agent, main session, workflow and subagent child runtime |
| Effective requests | Model HTTP(S) requests sent by the default AI SDK provider |
| Ineffective requests | WebFetch, MCP, OAuth, plugins, Bash/tool, Desktop/Web renderer, `custom` provider transport |
| Config owner | The routing registry shared within the Spark CLI process |
| Persistence | None; re-read after a process restart |
| Protocol/config | The private requestAuth keeps only the existing optional apiKeyId, and adds no protocol field, user config or environment variable |

Desktop `desktop-continuous` and phone `web-remote-replayable` still only describe session/task message delivery.
This capability only changes the final HTTP destination from the Agent to the model provider, and does not change stream, snapshot, queue, owner,
workspace identity or recovery semantics.

## State and timing

```text
AI SDK provider request
          |
          v
ProviderEndpointRoutingPort.resolve
          |
          +-- snapshot fresh (< 5m) -------------------+
          |                                            |
          +-- snapshot stale / absent                  |
                    |                                  |
                    v                                  |
          shared in-flight agent/configs GET           |
                    |                                  |
          +---------+----------+                       |
          |                    |                       |
       valid code=0       timeout/error/invalid         |
          |                    |                       |
    atomically replace     keep last-known-good         |
    mapping snapshot       or cold-start direct         |
          |                retry no sooner than 30s     |
          +---------+----------+-----------------------+
                    |
                    v
       endpoint match -> rewritten/original URL
                    |
                    v
       HTTP proxy / No Proxy / custom CA
                    |
                    v
            provider streaming response
```

- A successful snapshot is valid for 5 minutes from when the refresh completes.
- An expired cache is refreshed only when a new model request arrives; no timer is created, and an idle process does not go online.
- Concurrent refreshes for the same routing key must be single-flight; all waiters observe the same atomic result.
- A config request takes at most 3 seconds, and the response body is at most 256 KiB.
- After a refresh failure, no config request is made for 30 seconds; an existing snapshot can keep being used until the next successful refresh, and a cold start with no snapshot connects directly.
- When a single model request is cancelled it must stop waiting immediately, but it must not cancel the config refresh shared with other requests.
- The JWT read after an identity mapping hit belongs to the same request cancellation boundary; cancellation must reject immediately, and a late read result must not go on to send the request.

## Config request and validation

The config request must be initiated through a separate general `HttpClientPort`, reusing the explicit proxy, No Proxy and custom CA.
It must not pass through provider endpoint routing, to avoid `/agent/configs` recursing into itself.

The request is a GET with no parameters. Apart from `Accept`, the source identifiers must reuse the same shared construction rules as
`buildSparkSourceHeaders`, sending:

- `Accept: application/json`
- `HTTP-Referer`, following the current runtime Spark endpoint origin
- `User-Agent: ZCode/<version>`
- `X-ZCode-App-Version` when there is a valid version
- `X-Title`, `Z Code@cli` for the standalone CLI/TUI and `Z Code@electron` for the desktop stdio Agent
- `X-Platform`、`X-Release-Channel`、`X-Client-Language`、`X-Client-Timezone`、
  `X-Os-Category` and a valid `X-Os-Version`
- If the existing `~/.spark/v2/telemetry-state.json` (or the directory for `SPARK_DATA_BASE_DIR`) contains a
  valid `deviceMid`, send `X-Device-Mid`; the config request must not create a new device identity
- When the account request's `requestAuth.apiKeyId` is non-empty, the config GET carries `x-api-key-id`; the value must be printable ASCII after trim.

The ID comes from the same PAT exchange result of the auth owner and is passed in through a dedicated parameter, not read from model request Headers.
`x-api-key`, `Authorization`, OAuth/PAT, the request body or the provider query must not be sent; a manual Provider
sends only the client source Headers. No GET is made while the snapshot is still valid; a single-flight refresh uses the ID of the starter.
A blank, control-character or non-ASCII ID does not enter the Header, but does not block the config refresh.

The shared source header injection point may only provide the Spark source identifiers above; even if wrongly injected
`x-api-key-id`, `Authorization`, Cookie or another undeclared header, it must not cross the config request boundary. The config GET
`x-api-key-id` can only come from the dedicated parameter of this `resolve`.

```text
runtime/env + OS/locale + existing deviceMid
                    |
                    v
       shared Spark source headers ------------------+
                                                     |
requestAuth.apiKeyId --explicit ID only-----------------+--> agent/configs GET
                    |
                    +----X----> Authorization / other model headers
                    +----X----> WebFetch / MCP / OAuth / tool
```

The config endpoint receives the provider `x-api-key-id` before the routing decision, which makes it a trusted sensitive control plane; the client must not log,
persist, or put it into the routing registry key, the snapshot or the error context.

Only the following responses can replace the current snapshot:

1. HTTP 2xx。
2. The `code` of the JSON envelope is strictly equal to `0`.
3. `data` is an object; a missing `proxyEndpoint` or an empty `mapping` means a valid empty snapshot.
4. mapping has at most 256 entries, and the whole set passes validation; a bad entry, a duplicate `from` or going over the limit rejects the whole set.
5. `from` and `to` are both HTTPS URLs, with no username, password, query or fragment.
6. `zcodeAuthorizationHeader` missing/blank attaches no identity; when non-empty it must be the fixed name, and `to` must hit the current
   runtime Spark origin's `/api/v1/ultra` or `/api/v1/ultra-zai` path family.

Fields in `data` unrelated to this feature are allowed. `to` is an arbitrary HTTPS target of the trusted control plane; this means that on a hit the original model
auth header and request content are sent to that target, so the server-side config publishing permission must be managed as a sensitive control plane.

## Matching and rewriting

- The mapping key is the normalized `scheme + hostname + effective port + pathname`.
- The URL parser handles scheme/hostname case and default port normalization; except for the root path, a trailing `/` is treated as equivalent.
- Matching ignores the model request query; on a hit the full `to` replaces the target, and the original query is appended to `to` as is.
- No hostname-only, prefix or wildcard matching, so that one mapping does not accidentally take over other APIs of the same domain.
- The method, existing headers, body, AbortSignal and response stream must stay unchanged; the final `Host` is generated by fetch from the target URL.
- The identity header declared by the routing decision must cover the three fetch input forms Request, URL and string, including calls with no
  `init.headers`; it must not depend on the SDK happening to provide headers.
- The URL rewrite must come before HTTP proxy/No Proxy resolution, so that the egress policy judges by the final target.
- The new provider/model config used for later Model creation must not lose the injected routing port; the execution facts of an already created Model stay frozen.

## Logging and privacy

- When the new snapshot differs from the previous one, log one `info`, containing only the mapping count.
- A refresh failure logs `warn` per the 30-second cooldown window, containing only the error category and the config endpoint host.
- A single hit may only log `debug`, containing only the source/target host and the normalized path.
- Logging the raw config response, query, headers, API Key, OAuth token, JWT, model body or model output is forbidden.

## Impact Brief

| Field            | Value                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------- |
| Developer intent | Assemble dynamic routing or the static gateway through the same port, keeping the public model request chain consistent |
| Capability       | provider endpoint routing                                                                                  |
| Change layer     | commit-effect / persistence / recovery                                                                     |
| Operating mode   | implementation-handoff                                                                                     |
| Primary seeds    | `createProviderEndpointRoutingPort`, `createProviderEndpointRoutingFetch`, `AiSdkModelExecution.bindModel` |
| Out of scope | UI, provider config persistence, non-provider network egress |

This capability has no UI surface, draft state or user submit action. The authoritative owner is the in-process routing registry;
Model execution, workflow child and script workflow child only hold a reference to the same port. The downstream that must be checked is
the provider fetch composition order and all default model adapter creation paths; the WebFetch/MCP/tool and desktop/phone delivery semantics are only
isolation invariants. The repo currently has no codegraph index, and the caller evidence comes from the live source seed above and the tests.

`x-api-key-id` has no UI, draft or persistence owner; its only authoritative source is the requestAuth.apiKeyId returned by the account auth owner, and its only sink is the current GET of the separate config `HttpClientPort`. The feature graph has added the
`supplies-x-api-key-id-on-stale-refresh` isolation edge; only the dynamic implementation consumes this value. This time no codegraph impact scan was run,
and the boundary is verified by the source call chain and the tests of both editions, without introducing conversation/E2E state combinations.

## Confirmed cases

New implementation replacement acceptance:

| Case    | Setup / Action                                   | Assertions                                             |
| ------- | ------------------------------------------------ | ------------------------------------------------------ |
| PER-019 | Two official endpoints, default port, trailing slash, query | The static target path is correct, the query is unchanged, and the number of remote config calls is zero |
| PER-020 | Different scheme/host/port/path and third-party URLs | The static implementation returns them as is, without widening the match scope |
| PER-021 | A static port sends Request/URL/string through the public wrapper | method/body/auth/signal/response unchanged, the old Host deleted |
| PER-022 | Repeated creation with the same endpoint/network, or a changed network | The factory sharing or isolation matches the existing process registry contract |
| PER-023 | Build after replacing the edition and actually send a model request | The default assembly goes through the static gateway, the dynamic source is absent, the public call chain and tests are kept |

PER-019 to 023 and the dynamic cases below are updated before implementation. The dynamic tests continue to cover cache, failure, cancellation and ID isolation;
this time there is no UI interaction change, and the entry is verified by real HTTP/model execution integration and by running the exported tree, adding no conversation product state.

| Case    | Setup                                                          | Action                | Assertions                                              |
| ------- | -------------------------------------------------------------- | --------------------- | ------------------------------------------------------- |
| PER-001 | Cold start, valid mapping | First model request | One config GET, the URL is rewritten on a hit |
| PER-002 | Existing snapshot within 5 minutes | Multiple model requests | No repeated GET, routed by the same snapshot |
| PER-003 | Snapshot expired, concurrent requests | Concurrent model requests | Only one GET is sent, the new snapshot is applied atomically |
| PER-004 | Existing snapshot, refresh failed | Model request | Keep using the old value, no retry within 30 seconds |
| PER-005 | Cold start, refresh failed | Model request | Keep the original URL and connect directly |
| PER-006 | Valid empty mapping | Model request after refresh | Clear the old forwarding and connect directly |
| PER-007 | Some mappings invalid/duplicate | Model request after refresh | Reject the whole set, the old snapshot is unchanged |
| PER-008 | Request carries query/stream/body | Hits a mapping | The query and request/response semantics are kept |
| PER-009 | WebFetch/MCP/tool/renderer | Initiates a non-provider request | Does not read or apply the routing snapshot |
| PER-010 | CLI or desktop stdio Agent initiates the config GET | Refresh routing snapshot | Carries the matching source, platform, language and timezone and the optional existing deviceMid |
| PER-011 | The account auth material that triggers the refresh contains a real apiKeyId | Refresh routing snapshot | The config GET carries the same-value `x-api-key-id`, and the log and snapshot do not contain the ID |
| PER-012 | The request-time material has no apiKeyId, even if the model header has a Key / Authorization | Refresh routing snapshot | The config GET does not synthesize or send `x-api-key-id` |
| PER-013 | A manual `x-api-key` is in the Request or RequestInit | Cold start refresh | Not passed through to the config interface, model auth is still kept |
| PER-014 | ID is blank, contains control characters or is non-ASCII | Cold start refresh | The config GET is still executed, but does not carry `x-api-key-id` |
| PER-015 | A fresh snapshot exists, a later request uses a different ID | Model request | Does not refresh the config, and does not send or cache the later ID |
| PER-016 | A refresh carrying ID A fails, and after the cooldown a request carries ID B | Refresh again | The second GET carries only ID B, ID A does not enter the snapshot |
| PER-017 | The source header builder is wrongly injected with sensitive or undeclared headers | Cold start refresh | Sends only the source allowlist; `x-api-key-id` can still only come from the triggering request |
| PER-018 | The first waiter carrying an ID cancels, another waiter still waits on the single-flight | Cancel during a refresh | Cancellation does not terminate the shared GET; the config GET uses the ID from when the refresh started |

Identity header cases:

| Case    | Setup / Action                            | Assertions                     |
| ------- | ----------------------------------------- | ------------------------------ |
| PER-024 | The ultra mapping declares the identity field, the target side has a JWT | The final request carries the fixed Bearer header |
| PER-025 | The ultra-zai mapping declares a case-variant field | Normalized to the fixed header name |
| PER-026 | Not logged in, JWT blank or read failed | Still routed, but no identity header attached |
| PER-027 | The mapping does not declare the identity field | Does not read the JWT, no header attached |
| PER-028 | The identity field points to another origin or another Spark path | The whole snapshot is rejected, the old snapshot is kept |
| PER-029 | The JWT changes between two requests | The next request reads the new value, the identity is not cached |
| PER-030 | Request, URL, string with no init.headers | The identity header reaches the final request in all cases |

### Test dimensions and pruning

| Dimension | Equivalence classes | Representative cases |
| ---------- | ------------------------------------------------------- | ---------------------------------- |
| Snapshot state | absent / fresh / stale / failure cooldown | PER-011, PER-015, PER-003, PER-016 |
| ID source | valid requestAuth.apiKeyId / manual Key / source header injection | PER-011, PER-012, PER-017 |
| ID form | explicit parameter / blank / control characters or non-ASCII | PER-013, PER-014 |
| Concurrency and cancellation | single request / single-flight multiple waiters / single waiter cancel | PER-011, PER-003, PER-018 |
| fetch input | URL/string / Request / Request + RequestInit override | PER-012, PER-011, PER-013, PER-030 |
| Identity state | logged in / not logged in / blank / read failed / login state change | PER-024, PER-026, PER-029 |
| Identity target | ultra / ultra-zai / other origin / other path | PER-024, PER-025, PER-028 |

Personal, team accounts and manual Providers use real HTTP regression: the account config GET carries the real ID; when an
ultra/ultra-zai mapping that declares the identity field is hit, the current Spark JWT is additionally carried if the target Environment is logged in, and the original model
auth is kept if not logged in. The manual config GET still carries no credentials, and model requests still use the manual Key. After the cache expires and the ID is switched, the previous request's
ID cannot be reused. Desktop/TUI/workflow and the SSH/WSL/Docker Source Server share the same adapter, target-side credentials and process-level port.

This feature does not change the conversation product state, and does not enter the conversation case catalog, coverage matrix or formal-proof.

The account ID is passed explicitly from the request-time auth material `requestAuth.apiKeyId` to the routing port; deriving it from model Headers, PAT or a manual Provider Key is forbidden. A manual Provider no longer passes credentials to the config interface.
