# web-remote-control

Phone remote-control admission, device list, transport, and read-only pages.

Entries operate external state through auth/HTTP/location/storage ports; the contract's device grouping and cache display types do not depend on implementation. entry's AbortSignal controls this navigation; transport's socket/generation controls the connection; during suspension and original socket probing, only raw frames from the current valid paired socket enter the adapter with only its ACKs passed, while ordinary app data and new sends still require paired. Only frame parsing and independent request correlation are extracted; no second recovery owner is created. Main/Host/CLI keep owning business state, and the phone stays replayable.

bootstrap requests only read responses. After the version guard validates the current request generation and version, accept side effects like the view epoch commit synchronously via \`onAccepted\`; stale, released, or version-mismatched replies must not produce that side effect.

Invalidation notices are consumed idempotently by bridge identity; the raw adapter's first degraded transition is the only recovery entry.
A selected task being recovered is not lost because the bootstrap workspace candidates lack it; absent targets are verified along the existing Host task navigation,
explicitly offline candidates keep disconnect semantics, and drafts without taskId do not enter task navigation. Old remoteSessionIds must not be cached.
The recovery rules above require an explicitly provided preferredWorkspaceKey; cold starts and full page refreshes reuse the initial selector, and when the old navigation
target is absent or offline, a bridgeable workspace is preferred, with no Host task navigation started for absent targets.

Each bridge's RPC client is bound by the acknowledged adapter's lifecycle signals. degraded/dispose
ends in-flight and not-yet-initialized calls, and late replies are void; suspension, brief disconnects, and replays of the same bridge do not revoke the signal.
Uncommitted drafts are recovered by the existing Composer failure handling, and registered commands keep reconciling via query/snapshot.

Full semantics: [Relay V2 spec](../../../../docs/web-remote-control/relay-v2-pairing.md).
