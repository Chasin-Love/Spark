# Context Window Usage State (current facts)

The conversation source of truth for context usage is V4 `ConversationSnapshot.usage`, not the renderer's legacy `taskRuntime`.

```text
CLI usage events -> ProductProjection.usage -> snapshot/delta
  -> SessionDataLayer -> composer toolbar / status UI
```

`V4ComposerToolbar` reads `snapshot.usage.contextWindow` to show usage. The UI never accumulates tokens locally and never stitches usage from the old task stream; after a restore, the snapshot overwrites.

## Cold restore after compact

Todo123: cold restore queries the Registry read-only by `runtime.getSessionModelSelection() ?? record.restoredModelSelection`
as the explicit identity, never requiring a complete thinking tier, never creating an execution Model, and never writing back a selection.
One history load fetches the capacity once, delivering the matching usage seed to the projection with the load result; no separate cache.
An unknown capacity is null in the internal seed's maxTokens, and the protocol still uses the whole contextWindow=null.
Used tokens are kept; once capacity is restored they can be shown again, never falling back to 200,000. Real usage events and new events during
restore take priority over the old seed; a same-model ModelSelected may update the cap but never recomputes usage.

```text
restored identity -> Registry metadata (once) -> history events + usage seed
                                           |
                                      backfilled live events
                                           |
                      continuous / replayable each keep their own delivery path
```

At cold restore the runtime projection may not have usage yet, so the first frame must restore the latest watermark
from active-branch persisted messages, never crossing the compact summary back to the pre-compact assistant:

```text
active branch tail
  ├─ assistant       -> provider total / input + output
  └─ compact summary -> truePostCompactTokenCount ?? postCompactTokenCount
                                              |
                                              v
                                      cold snapshot usage
```

With runtime `contextUsed > 0` the runtime still wins; only the cold-restore fallback picks the above watermark in reverse order.
Only a boundary with valid tokens on a persisted user compact summary counts as a new watermark; an old assistant
boundary or incomplete history keeps using the existing assistant tokens fallback. The boundary watermark carries no pre-compact
request cache, consistent with hot-state `CompactCompleted`.

## Provider registry hot update

After the settings page changes the current model's `contextWindow`, the provider registry should apply the new capacity to existing
sessions' runtime and the V4 conversation projection at once. The projection update only replaces
`snapshot.usage.contextWindow.maxTokens`, keeping the existing `usedTokens`; it must not wait for the next
`ModelComplete` to recalibrate.

When the registry clears the current model's explicit `contextWindow`, the runtime uses `undefined` for unknown capacity,
and `ModelSelected.contextWindow` uses `null` for "explicitly cleared". After the V4 conversation projection receives
`null` it must clear `snapshot.usage.contextWindow` to `null`; a missing field exists only to tolerate old events,
never to mean cleared. While capacity is unknown, later `ModelComplete`s keep accumulating tokens, but must not rebuild
the window object with `maxTokens: 0`; the projection keeps the latest context usage internally, republishing when capacity is restored.

```text
provider registry(contextWindow changed)
  -> active session runtime.updateConfig
  -> ModelSelected(same model + new contextWindow | null)
  -> ProductProjection.usage.contextWindow.maxTokens | null
  -> desktop-continuous / web-remote-replayable each publish over their original delivery boundary
```

This is a capability metadata hot update of the same model, producing no model-switch marker and recomputing no used tokens.
