# desktop-web-remote-relay

Isolates Main's HTTP, storage, and device WebSocket from manager assembly.

Only index.ts/contract.ts are for external consumption. The manager still solely owns the window runtime and attachments; transport solely owns socket/generation. storage keeps only non-sensitive identity, and clearLegacy merges concurrency and is retryable on failure. Credentials are read from the injected port; HTTP errors return only a classification.

Full semantics are in [Relay V2 spec](../../../../../docs/web-remote-control/relay-v2-pairing.md).

## Notification reporting owner

MobilePushConnection manages HTTP notification eligibility, execution ownership, and single-shot reporting per account and environment, and does not open a WebSocket for notifications. The remote-control transport is held independently by each window runtime and is unrelated to notifications. Notifications and remote control share the persistent device-registration owner. Switching accounts or environments aborts old requests and clears execution ownership; repeat logins on the same account do not clear notifications; events are deduped in memory after the attempt, with no retry or resend. GET status negotiates HTTP capability, POST events returns a handling receipt, and a receipt does not mean phone delivery.
