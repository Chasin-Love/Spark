# WebSearch Provider Domain Allowlist

## Background

WebSearch makes internal model requests through the provider-native `web_search`. Not every Anthropic-compatible endpoint supports this server-side tool, so the runtime only exposes `WebSearch` under confirmed vendor domains.

## Rules

- WebSearch is enabled only for connections with `providerKind === "anthropic"`.
- Domain matching is based on the `baseURL` hostname, not the provider id or model name.
- The root domains and all subdomains of `bigmodel.cn`, `z.ai`, `deepseek.com` and `z.ai` are allowed.
- For example `bigmodel.cn` is covered by the `bigmodel.cn` subdomain rule; `forge.z.ai` is covered by the `z.ai` subdomain rule.

## Impact

This only affects agent-side tool exposure and the provider-native WebSearch projection; it does not change the desktop continuous link, the mobile replayable recovery semantics, or endpoint resolution for normal model requests.
