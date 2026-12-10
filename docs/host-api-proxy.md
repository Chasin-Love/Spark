# Host Business API Proxy Support

## Background

Electron's Renderer, WebView and `electron.net` use the Chromium Session proxy; the Window Host is a separate Node process, and `NodeApiClient` uses Node `fetch` by default, so it does not inherit `session.setProxy`. Under a mandatory-proxy network, OAuth token exchange and other Host business APIs fail on direct connections.

## Minimal Approach

Only add a request-level transport at the `packages/services` Host API exit, wired through the existing `NodeApiClient` `fetchImpl` injection point:

- Proxy, No Proxy and CA read from the existing `AppSettings`;
- The policy lazy-loads and freezes on the Host's first request;
- No Proxy is judged against the request's final URL;
- With no explicit proxy, stay direct; when explicit proxy config fails, do not fall back to direct;
- Only `NodeApiClient` is covered; the Renderer, Electron Session, Agent, Bot, telemetry and other bare `fetch` are unchanged.

```text
AppSettings
    |
    v
Host Node transport -- final URL -> No Proxy? --+--> direct
    |                                           `--> proxy
    v
NodeApiClient -> OAuth / Coding Plan / client-scenes / provider APIs
```

## Boundary and Follow-up

This round does not bring the CLI adapter into services directly, nor set a Host-process global dispatcher. Host and Agent sharing a Node egress adapter can be a separate later change, avoiding widening this ticket's regression surface across model requests, WebFetch and HTTP MCP.

## Verification

Cover direct-without-proxy, proxy forwarding, No Proxy hits, no-direct-on-proxy-error, and routing after endpoint rewrite; existing timeout, abort and response stream semantics must stay unchanged.
