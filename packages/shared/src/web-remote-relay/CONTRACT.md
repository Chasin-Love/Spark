# web-remote-relay

Defines Relay V2 messages, HTTP structure, and connection lifecycle rules.

contract.ts is the wire schema and error classification; domain only computes backoff and heartbeat intervals, and adapters own the timers. Each transport exclusively owns retry/heartbeat, and stop clears both timers. No JWT/token may be logged, and no task/workspace state is held.

Full semantics: [Relay V2 spec](../../../../docs/web-remote-control/relay-v2-pairing.md).

## Mobile notifications

mobilePushEventSchema / mobilePushRunSchema describe only HTTP notification payloads and do not enter Relay WebSocket messages. collectMobilePushEvents only classifies admitted online-state changes, handling neither initial/recovery nor IO.
