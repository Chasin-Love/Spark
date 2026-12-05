# Task groups

The control-side Host exclusively writes cross-workspace group organization state, reusing the tasks-index's old group tables.
The CLI and remote project services do not accept Groups. Structure reads are side-effect free, and task contents come from the existing Host tree.

move is a single-node relative-position command: source and target anchors are re-checked inside the transaction, not overwriting the whole store from a visible snapshot.
All references are isolated by canonical workspace identity and taskId; the service validates Host identity and task facts.
A remote going offline does not delete members, and no connection is built through the group service. Canceling a group keeps all tasks and member order.

admit only registers first appearances or first system-type marks; a separate additive table records whether the user has organized it and the creation receipt,
so repeat refreshes cannot overwrite a manual move-out and late creation replies cannot overwrite later organizing. Registration state does not copy session facts.
All writes broadcast state:task-groups after commit; failures do not broadcast, and clients keep the accepted structure and refresh.

Spec: docs/ui/task-grouped-view.md. Desktop continuous and phone replayable reuse the same organization owner.
