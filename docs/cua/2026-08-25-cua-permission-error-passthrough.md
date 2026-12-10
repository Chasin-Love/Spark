# CUA permission error passthrough and recovery contract

- Date: 2026-08-25
- Status: implemented, pending MR review
- Related: producer `forge-cua` !576, consumer `z-code` !2315

## Decision

Spark no longer consumes or generates `CUA_PERMISSION_REQUIRED`. CUA Helper/Broker failures enter the model and ToolCallRow as ordinary MCP
tool errors; after reading the accurate error, the model itself decides to call the read-only `request_access`, re-activate
the app, or re-observe. Ordinary errors themselves still have no UI side effects; only a real-time
`request_access` structured permission snapshot validated by official-CUA authority can trigger a separate Host confirmation flow.

## Root cause

```text
permission_denied
  -> producer guesses macOS TCC
  -> MCP structuredContent flattened into text
  -> Renderer includes("CUA_PERMISSION_REQUIRED")
  -> automatically requests Accessibility + Screen Recording
```

`permission_denied` carries different failures at once: TCC, foreground policy, Windows UIPI, Linux input, invalid native
capabilities, and more. Further cross-layer subdivision and double-checking would introduce a new state machine, yet still cannot prove a real permission gap from a generic error code.
Removing the automatic classification is therefore more reliable than narrowing it further.

## New chain

```text
Helper/Broker original error
        |
        v
ordinary MCP error + original message + delivery evidence
        |
        +--> ordinary ToolCallRow / continuous / cold replay
        |
        v
model chooses request_access / activate / re-observe / stop

official live request_access typed metadata
        |
        v
desktop-continuous local Host rechecks fresh status
        |
        v
Spark confirmation -> existing permission onboarding
```

## Invariants

- The producer never returns `CUA_PERMISSION_REQUIRED`, and the consumer never scans for that string.
- The Renderer never auto-opens a confirmation box, system settings, or permission onboarding because of a tool error.
- The settings page and Composer status entries are kept. Beyond that, the local macOS `desktop-continuous` official
  `request_access` real-time result may pop a Spark confirmation box first when permission is clearly missing; system settings must not open before the user confirms.
- `request_access` stays read-only: it never prompts system permissions and never creates a new Helper.
- `request_access` text parsing only serves Tool Card display and must never become a behavior trigger. Triggers must come from
  the producer's namespaced `_meta`, official authority, and a strict runtime schema.
- When `action_sent=true` or `request_delivery_state=possibly_sent`, the original action must never be auto-replayed.
- `broker_unavailable` keeps using `CUA_NOT_READY`, because it expresses transport readiness and retry safety,
  not permission inference.
- desktop continuous and mobile replayable show the same ordinary failure facts; live permission observation
  only exists in local desktop continuous; mobile never receives that event and never starts an independent Helper.
- Old strings in historical transcripts are shown as plain text only and must never re-trigger side effects.
- After authorization returns, only the Helper is restored and permissions refreshed; no task command, continuation, or automatic tool replay is sent.

## Coverage

- producer unit + stdio MCP: both TCC-shaped and non-TCC `permission_denied` are returned as-is.
- producer fault: `possibly_sent` is preserved and dispatch is not duplicated.
- consumer unit: Root/ToolCallRow carries no permission gate, and old error text has no side effects.
- consumer live observation: only official `request_access` with valid metadata triggers; third-party same-named tools,
  malformed metadata, snapshot/recovery/mobile/remote all have no side effects.
- conversation replay: the failed ToolCallRow, later assistant content, and cold restore are consistent.
- package: a new package with the same semver but a different buildId replaces the old Helper.
- Real model: everything uses Kimi K3, and the app's final state is verified by an independent oracle.

Current deterministic replay artifact:
`packages/desktop/.e2e-artifacts/desktop-e2e-20260824-194204-941`. This artifact proves that an ordinary MCP error containing the historical
`CUA_PERMISSION_REQUIRED` text produces only one failed tool row, with live/cold restore
consistent and no automatic permission popup; it does not replace the Kimi K3 real-model gate.
