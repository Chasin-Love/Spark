# Conversation Row structural sharing

## Background

On 2026-09-29, a renderer stress test with an isolated HOME and a mock provider found that after a foreground GC the JS heap was about 200MB, of which large strings took 138MB. Those large strings had only 36 distinct values but 730 copies. For example, the same 200KB tool `inputText` was stored 112 times, and the `input.content` parsed from it was stored just as many times.

Two compounding factors caused this:

1. **Historical snapshots kept alive by a closure chain.** `SessionPane` reuses the same instance when switching tasks, and its mount point has no `key={sessionId}`. Its `useCallback` closures share each render's V8 Context, so they alternate into a chain that keeps every historical render's `state` alive, i.e. the projection snapshots. Measured: 220 render scopes and 134 states kept alive.
2. **Zero row-object sharing on whole replacement.** When `ConversationProjectionStore` receives a `snapshot` frame it replaces everything per "rule 1", and all row objects come from the fresh deserialization. `row.upserted` is swapped for a new object too. So every retained historical snapshot holds its own set of large strings, never sharing even when the content is identical.

Factor 1 decides how many snapshots can be retained; factor 2 decides how big each snapshot is. This plan fixes factor 2: identical data is kept only once, so a retained historical snapshot only costs arrays and row shells.

## Design

```
host frame ──► ConversationProjectionStore.handleFrame
                 │
   snapshot 帧   │  rows.window 每一行 ──► rowPool.shareRow(topic, row)
   deltas 帧     │  row.upserted / row.appended 命中的行 ──► shareRow
                 │  row.delta 命中的行 ──► remember（只登记，不比较）
   rows/range    │  并入的更早行 ──► shareRow
                 ▼
          ConversationRowPool（SessionDataLayer 持有，生命周期长于 store）
            Map<topic␀rowId, WeakRef<row>> + FinalizationRegistry 清理
                 │
                 ├─ 池中旧行已被 GC 或不存在 → 登记新行，原样返回
                 └─ 旧行存活 → shareStructure(旧行, 新行)
                        深相等   → 直接返回旧行（引用不变）
                        部分相等 → 新壳 + 复用未变的子值（包括旧字符串引用）
```

- **The pool lives in `SessionDataLayer`, not in the store.** After keep-warm (default 30s) expires, the store is closed, and a cold open creates a new store. But old snapshots may still be alive on the closure chain at that point, so the pool must span stores for a cold-opened new row to reuse those still-living old rows.
- **Only `WeakRef`.** The pool itself never extends any row's lifetime. After a row is GC'd, a `FinalizationRegistry` removes its entry; before removal it confirms the entry is still the same `WeakRef`, so a newer row registered later is not deleted by mistake.
- **The key is `topic + rowId`.** No sharing across sessions. After a rewind, a rowId may be reused with different content, but sharing only happens where values are deep-equal, so the semantics are safe.
- **`shareStructure(prev, next)`：**
  - Only plain objects and arrays are recursed; every other type returns `next` directly.
  - Primitives are compared with `Object.is`. A string equal in content but different in reference returns prev's string, so next's copy can be GC'd.
  - `next` is never mutated: `next` may come from apply.ts structural reuse and be referenced elsewhere.
- **snapshot frames**: every row goes through sharing. If every shared row is `===` to the current window's corresponding row and the lengths match, the window array itself is reused too.
- **`row.delta` is not compared.** New strings from streaming appends are genuinely new, and per-frame deep comparison would only burn CPU; here the new row is just registered into the pool, and sharing happens when the final `row.upserted` arrives.
- **Semantics unchanged.** Sharing only reuses references; values remain deep-equal. The sharing logic lives in the UI store layer and does not change `@spark/shared`'s `applyConversationDelta`, because apply.ts's contract is that client apply gains no semantic branches.

## Impact

- Desktop `desktop-continuous` and phone `web-remote-replayable` go through the same `ConversationProjectionStore`; delivery semantics are unchanged, only object identity is more stable.
- Reference-equal rows make memoized row components skip rendering. That is expected, because the data genuinely did not change.
- The closure chain itself (factor 1) is out of scope this time; for further treatment, `key={sessionId}` or splitting SessionPane can be evaluated separately.

## Verification

- Unit tests: `packages/ui/test/conversationRowSharing.test.ts` (shareStructure and the pool), plus the store/layer cases in `packages/ui/test/v4SessionDataLayer.test.ts` (duplicate snapshot, upsert, cold open after keep-warm expiry, cross-topic isolation).
- Runtime: stress test with an isolated HOME, only switching tasks 18 times, then count large-string copies from a heap snapshot against the baseline (144 states, 790 copies / 150MB, heap 213MB).

## Verification results (2026-09-30)

A/B conditions: the same seed data (isolated HOME, mock provider), cold start → send 2 rounds of large-file tool calls → switch 9 tasks 2 rounds each → GC → heap snapshot.

| Metric                            | Before          | After              |
| --------------------------------- | --------------- | ------------------ |
| JS heap after GC                  | 93.3MB          | 68.1MB             |
| >=20KB large-string copies (37 distinct values) | 216 copies / 39.3MB | 89 copies / 14.9MB |
| Max copies of a single inputText  | 32              | 10                 |
| States kept by the closure chain  | 37              | 37 (not handled by this plan) |

The remaining copies mainly come from UI derived layers, such as sliced strings for rendering and `assistantWorkRows`, which are not projection rows and are out of this plan's scope. The more states the closure chain retains, the bigger this plan's payoff: in long sessions state can reach hundreds of copies, and memory is saved in proportion.
