# Assistant Streaming Text Rendering (current facts)

Assistant body text comes from the V4 `assistantText` row. The CLI reducer produces row deltas; after `ConversationProjectionStore` applies them, `ConversationRowView` hands the current complete `row.text` to `MessageResponse`/Streamdown for rendering.

There is no legacy `useTaskStreamEvents` 50ms batch and no UI-maintained word-by-word reveal queue. Pacing is decided by authoritative delta arrival and React rendering; the end state must match the snapshot's row text character for character.

```text
CLI text event -> ProductProjection row delta -> SessionDataLayer
  -> ConversationProjectionStore -> ConversationRowView -> MessageResponse
```

Optimizing the streaming experience must not generate a second body copy in the UI or rewrite the final text with a timer; batching must preserve seq, rowId, and snapshot/delta convergence semantics.

## Compute boundaries for streaming updates in long sessions

Text appends must keep the current reasoning / assistantText visibly updating. The message projection remains the sole source of body text;
no reveal queue, delayed batching, or second copy of message state is added.

- Plugin display adjudication computes the most recent turn in order of first appearance per turn; dedup and superseded-tool lookup must not form nested full scans that grow with history size.
- Navigation previews keep the existing whitespace normalization, paragraph cap, character cap, and ellipsis semantics. Only scan the prefix needed to determine the preview; never process all historical body text before truncating on every append.
- With sharing off, no share turns or summaries are built; when opened, build from the current authoritative snapshot, then keep responding to updates. Navigation query and share product turn identity semantics stay unchanged, and the share catalog is grouped once per turn.
- Desktop continuous and mobile replayable use the same pure derivation logic; theme, language, scroll following, and share selection behavior stay unchanged.

```text
row delta → authoritative projection → timeline / current text
                           ├→ bounded navigation preview + linear plugin adjudication
                           └→ build catalog when sharing opens
```

## Invariants for per-frame derivation cost

The desktop continuous profile's `flushWindowMs` is 30ms (`packages/shared/src/forge-protocol-v4/core.ts`),
and adjacent deltas with the same `(rowId, path)` are already merged server-side by `coalesceConversationDeltas`.
The renderer therefore receives about one append per ~33 frames/second, and **does not throttle a second time**.

Architecturally, history is frozen: `advanceConversationRowsPartition` reuses the history array reference when only the tail turn changes,
virtual history turn memos bail out wholesale, and the turn currently streaming stays in the normal document flow as the live tail
(`ConversationTimeline.tsx`, not entering the virtualizer's measurement). Cost concentrates inside the live turn, independent of history length.

Therefore, per-frame derivation inside the live turn must hold three lines:

- **Pure appends must not recompute the stabilized prefix.** `row.text` grows append-only, decided via `next.startsWith(prev)`.
  Derivations that linearly scan the full text (code-comment projection, code range lookup, image merging, formula normalization, citation projection)
  must reuse the previous result when the prefix is unchanged and process only the incremental tail. Non-prefix changes (snapshot backfill, session switch)
  are the only cases allowed a full recompute, and then the body must not be trimmed to the old progress.
- **Derivations consumed only at the end state stay out of streaming frames.** Results read only when the turn ends
  or the user triggers them, like copied text, code-comment cards, and file summaries, must not be computed frame by frame during `isRunning`.
- **Context values provided to the live turn subtree must be referentially stable.** A context change bypasses every downstream memo
  bailout, and an inline object literal makes the whole subtree re-render with every streaming frame. A value only changes identity when its semantics change.

`renderStreaming` being in `messageComponents`' memo deps is **intentional**, not pollution:
it decides `enableSyntaxHighlighting` and `renderMermaid`, with highlighting off during streaming and on after completion.
The whole-message reparse at the flip moment is the known cost of this semantic; removing it requires moving the highlight switch
from the components closure into context, not simply dropping it from the deps.

Regression covers continuous thinking and body appends under long history, final-text consistency, navigation preview, and the share toggle.
Performance evidence must record loaded row counts, data shape, build, platform, and message pacing; React Scan is used for update reasons,
and a same-scenario profile with Scan off for cost comparison. Component fixtures cannot substitute for full app-chain evidence.
