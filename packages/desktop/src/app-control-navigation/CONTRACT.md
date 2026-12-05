# App explicit session navigation bridge

The desktop transport adapter of SCT03 implements the Host AppControlNavigationPort. Project authorization and target resolution are the responsibility of AppControlService; this module only correlates requests, trusted windows, renderer generation, cancellation and receipts, and holds no session facts or accepted queue.

The Host sends a request through the existing parentPort, and Main resolves the unique window from the current BrowserWindow registry by the explicit uiTarget; when absent it uses the trusted Host→window binding. A non-existent explicit target does not fall back to the current window, and the receipt sender is bound by the real IPC connection. The Renderer registers the capability after the original task navigation hook is mounted, and unmounting, reload (main-frame navigation commit), renderer process exit, window close or Host exit invalidates in-flight requests; a navigation intercepted by the navigation guard is not committed and does not invalidate the registration. An unregistered UI immediately returns unavailable. The phone does not register this IPC capability and does not receive desktop navigation.

```text
AppControlService → Host bridge → Main window bridge → platform → original navigation owner
                         ↑             ↑                         ↓
                   scope / abort   generation guard ← receipt of the actual navigation commit
```

Sending an event does not mean opened. Only a real navigation receipt matching the request and the current generation can return opened; the Host re-verifies the trusted connection when closing out. Cancel sends a revoke event for the same request, and the renderer must re-verify the signal at the async boundary. All pending correlations are removed after completion or teardown, with no retry, persistent cache or business-timeout inference.

## SCT07 read-only source resolution

Per [App control spec 3.1](../../../../docs/architecture/zcode-app-control-design.md#31-跨项目只读发现修正2026-10-23), the Host entry injects a read-only resolver into `createLocalServices.resolveAppControlDiscoverySource`. Project entry filtering and body / write authorization are still the responsibility of the service layer; this module only resolves existing online sources and proves the connection generation of this read.

- Prefer reading `windowRemoteConnectionRegistry.getOnlineSource`; when there is no online registered source, match the hostId by the existing manager state, then call `getOnlineConnection`. It does not initialize the manager, connect, start an Agent, call identity binding or `resolveWorkspace`.
- Only allowed when the current Server explicitly declares `virtualProjects: true`. Even if a registered source has a compatible `IProjectService`, it cannot replace the capability declaration; when unsupported it throws an error with `code: source_unsupported`. Offline, no project proxy or a stale generation is treated as the source being unavailable.
- `projects` only exposes the `readTree` contract, uses the original project proxy directly, and keeps the source hostId and workspaceIdentity of projects and tasks. Identity must not be rewritten through `bindRemoteProjectIdentities`.
- The registered handle may stay the same on reconnect; at resolve time it captures the handle, services and `physicalOwner()`, and `assertCurrent` re-verifies the three and the online capability. The manager fallback captures `ManagedSourceServerConnection` and re-verifies that the current object is strictly equal. The caller calls `assertCurrent` after the async read, rejecting late results from a disconnect or a new generation.

```text
Existing online registered source ─ preferred ─┐
Existing manager online connection ──┴→ capture generation → original readTree → assertCurrent → discovery result
                                                        └→ disconnect / new generation: reject
```

This resolver has no cache, persistent state, retry or navigation event; desktop and phone keep using the original session tool result channel.
