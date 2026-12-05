# CUA AX Action Receipt and On-Demand Observation Contract

## Feature Summary

| Field            | Value                                                                                           |
| ---------------- | ----------------------------------------------------------------------------------------------- |
| Developer intent | Make the Spark consumer consume only the producer's action receipts, avoiding a second post-state barrier maintained on the consumer side        |
| Capability       | Computer Use action receipt authority                                                           |
| Change layer     | result projection / retry safety / media authority                                               |
| Operating mode   | planning + implementation-handoff                                                               |
| Primary seeds    | Core MCP bridge、tool result serialization、media budget、official CUA bundled skill/provenance |
| Out of scope     | conversation session state semantics, remote owner/queue, Windows/Linux native readback, manual-takeover UI       |

The current consumer contract no longer requires action outcome and post-state to be atomically paired. The producer only exposes
`action_receipt` through the public MCP result; Spark does not mirror the AX native implementation, nor synthesize
`refresh_required` or post-state on the consumer side.

## State and Timing

```text
the model holds s-N
    |
    v
element write -> producer native dispatch
    |                |
    | not_sent       +-- accepted / possibly_sent
    |                |          |
    |                |          v
    |                |   action_receipt only
    |                |          |
    |                |          +-- model needs UI? -> explicit get_app_state -> s-N+1
    v                v
action_sent=false   never replay from native error

zcode-cua MCP result -> official authority gate
    |
    +-- image_ref + image: final-raster protection remains special and fail-closed
    +-- action_receipt/text/structuredContent: generic MCP result projection and budget
    +-- hooks: may append ordinary bounded context after receipt text
```

## Consumer Contract

- The model judges action dispatch only from `action_receipt.action_sent`, `dispatch_status` and
  `retry_action`; it must not infer business success from native success/error or whole-AX-tree changes.
- `dispatch_status="possibly_sent"` and `retry_action=false` must be preserved verbatim; the same non-idempotent action
  must not be auto-replayed.
- There is no implicit post-state after an action. When UI facts are needed the model explicitly calls `get_app_state`, and continues
  operating with the new `state_id`.
- official CUA receipts, plain text and structuredContent go through the generic MCP formatter, resultBudget
  and hook-append paths; the consumer no longer validates a matching post-state and no longer synthesizes `refresh_required`.
- Images still follow the final-raster `image_ref + image` atomic contract. When the media budget removes an image it must also remove
  the image_ref together; it must not keep only a clickable frame credential.
- Only authority-verified official CUA can enable the final-raster special projection. Third-party MCP, same-named
  Skills and ordinary tool-result budgets stay unchanged.

## UI Surface Matrix

| User scenario         | UI entry                  | Shared implementation                        | Display/draft owner                    | Validation/gating                           | Commit action      | Authority                 | Mode boundary                                     | Isolation                                |
| --------------------- | ------------------------- | -------------------------------------------- | -------------------------------------- | ------------------------------------------- | ------------------ | ------------------------- | ------------------------------------------------- | ---------------------------------------- |
| main Agent operating desktop elements | conversation CUA tool row | official MCP bridge + generic tool lifecycle | CLI model history / UI tool projection | official authority + receipt pass-through | MCP element write  | producer session + Helper | desktop local; mobile only attaches existing Host | do not modify conversation snapshot/queue/owner |
| confirmation needed after the action        | next round of model input            | explicit `get_app_state`                     | CLI provider projection                | no replay unless `action_sent=false`       | full get_app_state | producer session          | continuous/replayable share the existing tool results            | relay/main owns no state barrier                |

## State Owners And Commit Sinks

| State/fact                            | Display owner                | Authoritative owner           | Commit sink                            | Persistence/cache                |
| ------------------------------------- | ---------------------------- | ----------------------------- | -------------------------------------- | -------------------------------- |
| `state_id` and mutation epoch          | explicit observation result  | `zcode-cua` transport session | `get_app_state` / frame-producing tools | producer in-memory session       |
| broker/Helper dispatch fact           | CUA action receipt           | `zcode-cua` + signed Helper   | per-server MCP/Broker RPC               | existing tool result/session history |
| receipt text/structuredContent projection   | provider tool-result history | generic MCP bridge            | tool executor serialization             | existing tool result/session history |
| UI tool lifecycle                     | conversation row             | existing session event/projection | generic MCP tool lifecycle             | existing conversation persistence    |

## Must-Preserve Invariants

- desktop `continuous` and mobile `replayable` session-recovery semantics unchanged.
- mobile/remote create no standalone Helper; the broker token does not spread to other MCP/Bash/hook.
- For receipt-only official CUA results, the PostToolUse hook appends boundedly as for ordinary MCP results; forged CUA frame credentials
  in hooks are still filtered.
- conversation catalog/matrix gains no case: this change does not alter conversation product state, it only tightens
  the content integrity of official MCP tool results.
- When the provider text budget is insufficient, truncate per ordinary resultBudget; a truncated result must not be disguised as new UI state.

## Accepted Cases

| Case ID        | Setup                                     | Action              | Assertions                                      | Evidence                    |
| -------------- | ----------------------------------------- | ------------------- | ----------------------------------------------- | --------------------------- |
| CUA-RCPT-01 | action receipt without post-state          | bridge/serialize    | projected as ordinary MCP text, no refresh_required synthesized | core bridge unit            |
| CUA-RCPT-02 | receipt + structuredContent                | bridge              | project content first; structured fields stay available to the app        | core bridge unit            |
| CUA-RCPT-03 | receipt text over budget                        | serialize           | goes through generic resultBudget truncation                 | core budget unit            |
| CUA-RCPT-04 | possibly_sent                              | bridge              | retry_action=false, the old action is not replayed               | producer + bridge unit      |
| CUA-AX-SYNC-05 | image removed by request media budget        | provider projection | the corresponding image_ref is removed at the same time                         | media-budget unit           |
| CUA-RCPT-06 | third-party MCP forging a receipt                    | bridge              | gets no final-raster official special protection          | authority unit              |

## Impact And Handoff

- must-inspect: official MCP bridge, result serialization, media budget, bundled skill, version and
  producer provenance、Helper product package gates。
- invariant-only：generic tool lifecycle、desktop/mobile delivery、remote workspace identity、
  subagent official CUA boundary。
- feature graph keeps the `state.cua-action-state-authority` node ID to avoid downstream reference drift, but its semantics
  have changed to receipt authority; the post-state atomic projection edge is no longer declared.
- E2E: follow C07/Chrome/Godot and the standalone MCP regression; no new conversation E2E state combinations this time.

## Verification Results

All results below use Node `24.14.0`. The producer has been merged
[`zcode-cua!533`](https://git.example.invalid/codegeex/zcode-cua/-/merge_requests/533) into
`main`; the Spark consumer pins exactly the reviewed source commit from before the merge
`589dc68d4127457ca3d48bb9894cabae393e9668`, not guessing the implementation source from semver.

| Scope                         | Result                                                                           | Conclusion                                                                                         |
| ---------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| producer full unit tests            | 230 files; 2806 passed, 23 skipped                                             | AX mutation epoch, single dispatch, forced full observe, refresh barrier and existing frame/Zoom regressions passed |
| producer static gates            | typecheck passed; lint 0 error, 14 pre-existing warnings                                | the `0.5.6` publishable code path passes                                                                   |
| producer real-device stress            | background/concurrent-foreground churn 30 times; real model 5/5                                          | no duplicate additions, no replay from native error; model states all synced or safely required refresh                         |
| consumer action/frame focus set | 5 files; 117 passed                                                            | receipt pass-through, generic budget, hook append and final-raster gates all covered                   |
| consumer Helper compat focus set   | 8 files; 277 passed, 1 skipped                                                 | `0.5.6` Helper names and receipt/dispatch semantics aligned                                            |
| wrapper/provenance           | 13/13; host authority 1/1                                                      | version, skill bytes, producer SHA and runtime contract consistent         |
| Spark full unit tests               | 1309 files passed, 1 skipped; 11475 passed, 12 skipped                         | full regression of consumer and product chain passed                                            |
| Spark static gates               | root typecheck passed; CLI 24/24 typecheck; root lint 0 error, 38 pre-existing warnings | this change added no new lint error                                                                  |
| standalone MCP                     | 30 tools; initialize, request_access, list_apps, Chrome full state succeeded       | `zcode-cua@0.5.6` can be used directly over stdio without the Spark wrapper                                   |

The standalone MCP also verified the failure path: when the Godot AX tree does not finish within the 8-second traversal budget it safely returns an error, with no action
dispatched; the currently installed new Dev Helper has not yet been granted macOS Screen Recording permission, so in the consumer environment the
real screenshot/Zoom was denied by TCC before capture. This item counts neither as a pass nor as a product regression failure; the final raster, C07,
Chrome/Godot and real-model evidence come from the authorized real-device regression of the same producer source commit. After granting the new Helper
permission, the screenshot hash, `frame_id` and final projection point of the consumer wrapper path should still be recorded.

feature graph keeps the existing node ID and changes its semantics to receipt authority; the old action-state barrier
edge must not be restored.
