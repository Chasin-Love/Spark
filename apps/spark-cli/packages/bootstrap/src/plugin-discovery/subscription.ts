import type { ConversationDelta, ConversationSnapshot } from "@spark/shared/forge-protocol-v4";

type Pending = ConversationSnapshot["pendingInteractions"];

// Old clients parse the interaction kind strictly; trim only the payload of that connection, keeping the original sequence numbers and other interactions.
function visibleInteractions(all: Pending, supported: boolean): Pending {
  return supported || !all.some((item) => item.kind === "pluginInstall")
    ? all
    : all.filter((item) => item.kind !== "pluginInstall");
}
export function pluginInstallSnapshotForConnection(
  snapshot: ConversationSnapshot,
  supported: boolean,
): ConversationSnapshot {
  const pendingInteractions = visibleInteractions(snapshot.pendingInteractions, supported);
  return pendingInteractions === snapshot.pendingInteractions
    ? snapshot
    : { ...snapshot, pendingInteractions };
}
export function pluginInstallDeltasForConnection(
  deltas: readonly ConversationDelta[],
  supported: boolean,
): readonly ConversationDelta[] {
  if (supported) return deltas;
  return deltas.map((delta) => {
    if (delta.op !== "state.updated" || !delta.patch.pendingInteractions) return delta;
    const pendingInteractions = visibleInteractions(delta.patch.pendingInteractions, false);
    return pendingInteractions === delta.patch.pendingInteractions
      ? delta
      : { ...delta, patch: { ...delta.patch, pendingInteractions } };
  });
}
