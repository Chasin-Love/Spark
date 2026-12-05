# Window topic resource forwarding

Registers the existing Host wiring; resource reading, validation, cancellation and release continue to be delegated to the services channel.

- Each validation parses the current logical session and confirms the service comes from the same physical connection; a matching path does not grant authorization.
- The existing channel is validated before and after every read; offline, a changed connection, or a missing Bot service is rejected, with no fallback to stale authorization.
- `reply` is not wired in by default; delivery of a normal Bot's final answer does not pass through this entry point.
- The host-injected resolve function is the only source of connection state; this module does not cache connection or session identity.
