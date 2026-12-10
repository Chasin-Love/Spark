# plugin-ui-bridge

The Host service is the bridge between the UI and the Agent MCP; the UI uses it through \`IPluginUiBridgeService\` and never reads HTML or connection config directly.

- prepare first gets the source-bound run credentials from the Agent, then merges resource reads with Main registration by runtimeId/token/generation/resourceUri; merging by renderer-submitted scope alone is not allowed. The Agent checks connection generation before and after resource reads.
- HTML cap is 16 MiB; mimeType accepts only text/html;profile=mcp-app or text/html; over-limit is rejected, not truncated. HTML goes Host to Main; the Renderer only gets a handle.
- The host reads provider/profile.id from the trusted account store and hashes it into accountContext, never passing a token. An account config change immediately expires in-flight opens and closes old instances; a same-account token refresh does not trigger a generation change. user_info updates conservatively re-validate instances.
- validate/close/recycle pass through the full instance credentials; recycle succeeds only when the Agent confirms no approval/call pin. Call ownership, permissions, cancellation, and terminal state are owned solely by the Agent; the Host does not cache execution results or replay tools.
- resources/read returns MCP contents as-is, decoded total capped at 8 MiB; the Agent also checks the MIME allowlist. Contents are not trimmed and do not pass through model summarization.
- Only local workspace Agents are supported; remote keeps the existing unsupported/plain MCP card fallback. It reuses the Host attachment, workspace identity, and session lease, and does not create a remote host.

- Sampling only passes through to an existing target workspace Agent, with no new/resumed execution, result caching, or replay; timeout/failure cancels the original operationId. Official base sampling results are returned under a strict schema.

Sampling passes requests and cancellations through a separate \`IPluginUiSamplingService\` descriptor, without expanding the resource bridge method set; when Web/remote is not injected, the capability is not declared.
