# Synthetic Timeline Dividers

## Background

The chat area has several kinds of non-body timeline dividers: context compaction, session fork, model change, goal verification target. These messages explain session state changes and are not assistant body text. For the new turn view model see [conversation-turn-view-model.md](./conversation-turn-view-model.md); for the persisted storage spec see [conversation-transcript-storage.md](./conversation-transcript-storage.md).

## Behavior constraints

- A timeline divider must first be classified as worklog or boundary, then turned into a ChatView render row.
- compact is an assistant turn's worklog: an auto compact completed may attach to a later assistant's history prefix, folded under "worked xxx"; running / retrying compact must stay visible.
- goal verification and session fork are boundaries: they must not attach to the previous or next assistant's history prefix / suffix.
- When context compaction starts, sending `/compact` immediately inserts a `context_compaction` started divider locally, so the user sees the "context is compacting" state right away; on completion, the same divider updates to completed.
- The local optimistic compact divider and the agent lifecycle divider must merge into the same UI message. An agent lifecycle divider may have no `inputId`; in that case, use "the newest local running compact divider + a non-local operationId" as the fallback match.
- A running `context_compaction` or `goal_verification` timeline is already dedicated progress feedback, so the bottom ChatLoading must be hidden during the corresponding active work. `session_fork` and `model_change` are only explanatory dividers and do not themselves hold the main turn's running state.
- running / retrying compact and goal verification are assistant output boundaries, not part of the previous or next assistant's working duration; before entering such a divider, any ordinary assistant still streaming must be frozen. A completed auto compact renders as a later assistant's worklog prefix, no longer frozen separately as a top-level boundary. `session_fork` and `model_change` do not freeze assistant duration.
- `session_fork` and `goal_verification` come from the agent / snapshot synthetic timeline and must restore with the snapshot.
- A legacy `model_change` is a renderer-local UI timeline marking where a model switch happened; after transcript v2, newly occurring model changes should be written on the agent side as `part.type="timeline"`. It still neither enters the agent context nor persists as an agent message.

## Stable identity

- `ForgePersistedMessage.id` stores the protocol-side original `messageId`. On snapshot restore, that id is preferred, so live messages and restored messages never use different ids.
- When an old snapshot has no `id`, the UI generates a fallback id from the timeline semantics:
  - `context_compaction`: `operationId`
  - `goal_verification`: `targetId + goalIteration`; `verificationId` only denotes the verifier attempt
  - `session_fork`: `parentSessionId + targetMessageId + targetCheckpointId`
- When aligning to a terminal snapshot, timeline dedup checks both the id and the semantic identity. This way, old data, replayable restore and the desktop continuous terminal snapshot never insert the same divider twice or move it to a wrong position.

## Multi-end boundary

This spec only adjusts message projection, restore dedup and ChatView rendering; it does not change the task realtime chains:

- Desktop still uses `desktop-continuous` direct realtime.
- Phone remote control still uses `web-remote-replayable` snapshot / gap restore.
- relay and the main process gain no new task/session business state.

## Model name read stability (SSV02)

When the same Host's model selection View re-reads due to a selection change, a historical model-change divider resolves the Provider name through the same-owner catalog kept by the existing hook. A full View's effectiveSelection and send validation still only consume the ready state; switching across Hosts/services does not carry over the old catalog. A truly missing or deleted Provider still shows its ID, never treating a temporary loading as the Provider being gone.

While an existing session's config has not yet restored, the toolbar must not borrow the new-task default model. The model menu's display and scroll animation are isolated per workspace/session; the first config restore shows the current name directly, never playing the old-and-new-names animation as if the user switched models. A known draft selection may keep showing; a truly empty selection and a read failure keep the existing fix entries.
