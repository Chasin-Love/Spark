# CUA permission error passthrough contract

## Conclusion

CUA no longer returns or translates `CUA_PERMISSION_REQUIRED`. Helper/Broker failures uniformly return as ordinary MCP
tool errors, and the model uses the accurate original error message to decide whether to call the read-only `request_access`, prompt the user to authorize,
or take other recovery actions such as re-activating the app or re-observing.

## Rationale

`permission_denied` is not equivalent to missing macOS TCC. A mismatched foreground window, a trusted Host's
`prevent_activation` policy, Windows UIPI, Linux XTest, invalid targets, and some native capability
failures can all use this error code. The producer cannot reliably judge the permission kind from a generic error code alone; having the consumer auto-pop a permission
dialog from the error text would spread one unreliable inference into product behavior.

## Runtime contract

```text
Helper/Broker error
        |
        v
ordinary MCP tool error + original message + delivery evidence
        |
        v
model chooses request_access / re-observe / activate / stop

official request_access success (macOS only)
        |
        v
read-only text result + namespaced typed permission metadata
        |
        v
trusted Spark Host may ask the user whether to open onboarding
```

- There is no producer-level macOS permission translation branch.
- There is no consumer-level error text scanning or automatic permission dialog triggered by ordinary errors.
- `request_access` stays read-only, only reporting the current authorization subject, permission states, and capabilities; it never pops a system dialog itself.
- A macOS success result carries a strict, versioned permission snapshot in MCP result `_meta["forge.cua/request-access-status-v1"]`,
  for trusted Hosts that have verified official-CUA authority to act on; the model-visible JSON
  text stays untouched. The metadata is not emitted on non-macOS, missing fields, or invalid enums.
- `accessibility=denied|stale` and `screenRecording=denied` are definite missing permissions; `unknown`
  is not enough to trigger permission guidance.
- The Host must confirm official-CUA authority, the exact `request_access` tool name, and live desktop
  delivery together, then have the UI re-read fresh state and ask the user. The producer itself never opens System Settings.
- The Settings page keeps user-initiated permission guidance.
- `action_sent`, `request_delivery_state`, and `retryable` remain safety facts;
  non-idempotent actions in `possibly_sent` must not be replayed automatically.
- `broker_unavailable` keeps using the existing `CUA_NOT_READY` contract, because it expresses transport readiness
  and a safe-retry boundary, not a permission classification.
- macOS, Windows, and Linux use the same error passthrough rule; error meaning is never rewritten by `process.platform`.

## Model recovery rules

- When the error explicitly mentions Accessibility or Screen Recording, the model may call `request_access` once to get status.
  If the result clearly shows a missing permission, tell the user authorization is needed and end the current turn; do not continue CUA, auto-retry, or promise to resume automatically after authorization.
- When the error is about foreground, focus policy, stale target, or capability, follow the recovery path the original error gives,
  without inferring a macOS permission problem.
- On `possibly_sent`, re-observe or read independent business state first; replaying the action verbatim is forbidden.

## Verification

- Real stdio MCP: the original `permission_denied` message reaches the model, with no
  `CUA_PERMISSION_REQUIRED`。
- `broker_unavailable`: still returns `CUA_NOT_READY`.
- `possibly_sent`: delivery evidence is kept and native dispatch is not duplicated.
- consumer replay: ordinary failed ToolCallRows display normally, live/cold restore match, and no automatic permission dialog appears.
- `request_access` metadata: valid macOS states are emitted per schema with the text verbatim; non-macOS, missing
  fields, and invalid enums emit no trusted metadata.
- The real-model gate uniformly uses the real model named by the eval provider config; final success must be verified by fixture-owned application state.
