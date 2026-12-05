# Workspace MCP trust

The target Host holds the user-domain record. `inspect` does not connect; `decide` re-reads the exact declaration under the lock and writes atomically;
`allows` re-validates at connection admission; `guard` wraps the whole MCP lease, protecting the connection, reuse, tools and resources.
An unknown, stale or corrupted record is rejected by default. Plugins and user-level ordinary MCP are outside the review scope of this module.
In-session requests, status queries and the underlying automatic reconnects reuse the in-memory admission result of this gate.
A revocation and a config change take effect when a session is newly created/restarted or the connection is explicitly reconfigured; a prompt refresh does not change the existing authorization.
An explicit disconnect, close and gate invalidation stop use immediately; committed side effects are not rolled back. The UI receives only the summary, the source and the redacted declaration.
Full spec: `docs/runtime-tools/mcp-status-list-control-plane.md`.

The optional AbortSignal of `guard` only invalidates the current gate, and does not close the shared raw lease; the settings owner cleans up serially and then hands over to the next workspace.
Subscription release by subscriber is not intercepted by the execution authorization. An invalid declaration provides no review summary, and a normal user source is not affected by a project read error.

The optional `onAdmissionChanged` receives the pending review count, the set digest and the workspace identity. The guard's
`refreshWorkspaceTrustAdmission` re-reads serially and publishes the change, only updates the session prompt, and neither connects nor grants permission.
After the gate is closed it no longer publishes, and no event is sent for the first time with no pending items; the authorization record remains the only source of execution authorization.
