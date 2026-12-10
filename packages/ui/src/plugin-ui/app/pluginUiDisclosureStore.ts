/**
 * The user's manual pin / collapse of a plugin card (renderer view state, not persisted).
 * The key is sessionKey + toolCallId; true = pinned resident (not in the collapsed area), false = collapsed (in the collapsed area), and with no record the default rule applies
 * (forced resident / auto-expanded in the latest three turns). The resource-level `showInline` is also written as true when the handle arrives (only when there is no manual record).
 */
const pinsBySession = new Map<string, ReadonlyMap<string, boolean>>();
const emptyPins: ReadonlyMap<string, boolean> = new Map();
const listeners = new Set<() => void>();

export function getPluginUiManualPin(sessionKey: string, toolCallId: string): boolean | undefined {
  return getPluginUiDisclosureSnapshot(sessionKey).get(toolCallId);
}

export function setPluginUiManualPin(
  sessionKey: string,
  toolCallId: string,
  pinned: boolean | undefined,
): void {
  const previous = getPluginUiDisclosureSnapshot(sessionKey);
  if (previous.get(toolCallId) === pinned) return;
  const next = new Map(previous);
  if (pinned === undefined) next.delete(toolCallId);
  else next.set(toolCallId, pinned);
  if (next.size === 0) pinsBySession.delete(sessionKey);
  else pinsBySession.set(sessionKey, next);
  for (const listener of listeners) listener();
}

/** The old global version propagated pin actions of other sessions to the current timeline; the snapshot now changes only with its own session. */
export function getPluginUiDisclosureSnapshot(sessionKey: string): ReadonlyMap<string, boolean> {
  return pinsBySession.get(sessionKey) ?? emptyPins;
}

export function subscribePluginUiDisclosure(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For tests: clears all records. */
export function resetPluginUiDisclosureForTest(): void {
  pinsBySession.clear();
  listeners.clear();
}
