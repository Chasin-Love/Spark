# Pre-request history read performance for providers

## Background

Before sending a request at each model step, the Agent Runtime reads the same `MessageHistory` multiple times. With a long history, if every read-only point deep-copies all entries through `toRuntimeEntries()`, message, content block, and metadata objects are repeatedly allocated; a further full deep copy at the provider projection entry amplifies synchronous CPU and GC cost even more.

This change only tightens the history-read and provider projection copy boundaries inside the Runtime, without changing message order, microcompact results, cache control, persistence format, protocol, or UI behavior.

## Ownership contract

`MessageHistory` is the sole authoritative owner of the message history inside the Agent Runtime. Once written into the history, an entry is used as an immutable value; to change history content, you must append a new entry, do a whole replacement, or apply copy-on-write only to the modified entry. In-place modification of a borrowed entry/message/content is forbidden.

The history offers three read modes with different lifecycles:

| Read mode                             | Cost          | Applicable scope                          | Contract                                                       |
| ------------------------------------- | ------------- | ----------------------------------------- | -------------------------------------------------------------- |
| `borrowReadOnlyRuntimeEntries()`      | O(1)          | synchronous, immediate read-only          | returns the current authoritative entries directly; the caller must not write to them or hold them across async boundaries |
| `[...borrowReadOnlyRuntimeEntries()]` | O(n) pointer copy | async tasks or compact boundaries needing a fixed member set | fixes the array members of that moment; entries still share immutable references |
| `toRuntimeEntries()`                  | O(n) content clone | a mutable independent copy or an external defensive snapshot | the caller may modify the return value without polluting the history |

No revision, version cache, or invalidation protocol is introduced. The Runtime re-calls borrow at every immediate read point and gets the authoritative array of that moment. Only code that explicitly crosses an `await` and must keep the scheduling-time boundary takes one shallow array snapshot at that read point.

## Sequence

```text
the same model step

microcompact
  borrow the current history A
  -> projection is read-only
  -> if a tool result is cleaned, replaceMessages with new entry/message

reminder evaluation
  borrow the current history B                 # fetched again, A is not reused
  -> may addAttachment

final provider projection
  borrow the current history C
  -> only when there is a memory update, create the request array with [...C, update]
  -> reorder / system projection    # input entries are not modified
  -> render clone message           # the only content-clone boundary per projection
  -> media/cache-control/request
```

The background memory agent and active compact keep using the scheduling-time member set in later async steps, so they take a shallow array snapshot at entry. After the shallow snapshot, even if `MessageHistory` appends or replaces, the entry set selected by that task does not change.

These two shallow snapshots only fix the array member boundary; they do not deep-freeze entry/message/content:

- Project Memory Extraction/Dream may consume `providerEntries` only after other turns, compacts, or rewinds following scheduling. The scheduling-time shallow array snapshot excludes messages appended later; the render step clones message/content when the Memory provider request is actually built.
- Active compact keeps `activeEntries` across async steps like summary requests, retries, and persistence. selection, provider render, and the final `replaceMessages` each clone the data they need to own.
- Both chains rely on the same immutability constraint: once an entry enters `MessageHistory`, in-place modification of its entry/message/content is forbidden; later changes happen only through append, whole replacement, or copy-on-write of the modified entry. Violating this constraint lets an already-scheduled async snapshot observe content changes made after scheduling.
- If in-place changes to history entries ever become truly necessary, scheduling-time content-level defensive cloning must be restored first, or an equivalent immutable snapshot mechanism introduced; the current shallow-snapshot contract cannot simply be reused.

## Projection copy boundaries

- attachment reorder, mid-conversation system projection, and legacy reminder moves only rearrange references or create synthetic entries; they must not modify input entries.
- `renderProjectedEntryToModelMessage` creates an independent message/content for each actual request message, isolating later media, cache-control, and serialization handling.
- When microcompact is not triggered, the read-only input is returned directly; only after it triggers is the array shallow-copied, and new entries and new messages are created only for the tool results actually cleaned.
- `toRuntimeEntries()` keeps its original defensive deep-copy semantics and is not used as an ordinary read-only API inside the Runtime.

## Complexity and boundaries

After the optimization, the history read itself is O(1), the member snapshot across async boundaries is an O(n) pointer copy, and provider message render remains the necessary O(n) content clone. The microcompact check and the final request each need one render, but runtime entries are no longer re-cloned before each render; within one model step, the full history is no longer re-cloned for each reminder read.

Token estimation, context usage string concatenation, SQLite cold recovery, and the `ModelRequest` event payload are not handled here; those costs need independent measurement and cannot be assumed gone from this change.

## Verification

- First lock down the defensive clone, provider projection isolation, and microcompact's no-input-pollution behavior with unit tests.
- borrow API unit tests cover re-reading the authoritative value after append, an old borrow no longer being the authoritative array after replacement, and the defensive clone still being independently modifiable.
- copy-on-write unit tests cover only the cleaned tool entry getting a new reference while other entries stay shared.
- Targeted tests, `pnpm typecheck`, and `pnpm lint` must pass.
- Use a long-history benchmark to compare the pre-send projection time before and after the optimization; the benchmark is only performance evidence, not a hard-coded product threshold across machines.
