# TUI Network Status Projection

Updated: 2026-07-15

## Current behavior

The TUI normalizes the generic HTTP boundary's `network_request_status` and the provider model request's
`model_network_status` into the same set of in-memory `NetworkRequest`. These states are shown in the right sidebar's
`APIs` section, and a separate network panel is no longer kept below the input box.

```text
session event
  -> app-session-event-handler
  -> app-network-events (normalize, merge by request id, keep at most 8)
  -> app.tsx networkRequests state
  -> app-sidebar-api.tsx (summary + the latest 5, the rest shown as more)
```

The sidebar summary shows together:

- the number of model requests in the current session usage;
- the number of WebFetch / WebSearch calls;
- the pending, error and recent counts of in-memory network requests;
- when expanded, at most 5 recent requests, including status, method, target and the available duration.

## Events and identity

- A generic HTTP event must contain a stable `requestId`, `method`, `url` and a
  `pending | complete | error` status.
- A provider model event maps to `source=model`, `method=POST`, with the target parsed from the provider/model/base URL
  metadata.
- The current merge key is `request.id` (built from `requestId`); a new state with the same id replaces the old row and moves to the top.
- At most 8 are kept in memory and the sidebar renders at most 5; these numbers are UI capacity, not a persistent protocol.
- `model_retry_scheduled` also updates the footer status; a request row is formed only after a new outbound attempt arrives.
- A WebFetch with a cache hit produces no network row, because there is no outbound request.

## Authority boundary

The network list is a live TUI projection, not persisted, not polling the debug proxy, and not a second authority of the runtime network state.
After a session is restored only the live network events received since the restore are shown. The usage summary can persist cumulative counts, but cannot infer each
historical request.

## Layout

`APIs` is a collapsible section of the sidebar, with its expanded state saved by the sidebar state. On a narrow terminal or with the sidebar closed this
section is not rendered; this does not affect request execution or event collection. The old description "a fixed three-line network panel below the input box, folded by priority on short terminals"
is no longer valid.

## Current code and tests

- `packages/contracts/src/events/session.events.ts`
- `packages/tui/src/app-network-events.ts`
- `packages/tui/src/app-sidebar-api.tsx`
- `packages/tui/src/app-session-event-handler.ts`
- `packages/tui/tests/tui-sidebar.test.ts`
- `packages/tui/tests/tui-sidebar-render.test.ts`
- `packages/core/tests/webfetch-tool.test.ts`
- `packages/core/tests/websearch.test.ts`

## Not yet covered

- cold restore of the network request list (the current product semantics explicitly do not restore it);
- an explicit composite identity across attempts. If in the future the same requestId can have multiple concurrent attempts, the merge key and the
  event contract must be changed first, and it cannot be done by only adding a column in the UI.
