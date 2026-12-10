// Root cause of the bug (R3A-B-07): when the ACK is lost, the remote ChannelClient dispose first rejects the in-flight sendText,
// ConversationComposer restores the submitted body back into the draft; at the same moment the tab loses remoteSessionId,
// V4PaneConversationProvider returns null, and the whole SessionPane is unmounted together with the composer.
// In the original implementation the subscription for "clear the composer after the command is authoritatively taken over" lived only in the component closure, and was lost on unmount;
// after reconnecting, the new composer refills the original text from the draft, and by the time the authoritative projection arrives nobody is listening, so the body remains,
// and when the user clicks send again a second ownership results.
//
// Fix: hand the submission that is "restored to the draft but whose command is not yet settled" to this module-level ledger, whose subscription to the registry
// does not die with the component instance; any mounted composer, after refilling the draft, claims settlement from this module.
// The ledger exists only in renderer memory (on the same level as composerDraftRevision), does not enter draft persistence or the protocol,
// and does not replay commands; it only delivers the authoritative conclusion the registry has already given to the composer currently holding that body.
import {
  pendingCommandRegistry,
  type PendingCommandResolution,
} from "@/v4/pendingCommandRegistry.js";

export interface UnsettledComposerSubmission {
  commandId: string;
  /** The full body frozen at submit time; the consumer uses it to confirm the refilled draft is still this submission and not new user input. */
  text: string;
}

type SettledListener = (submission: UnsettledComposerSubmission) => void;

interface TrackedSubmission extends UnsettledComposerSubmission {
  settled: boolean;
  unsubscribe: () => void;
}

const trackedByScope = new Map<string, TrackedSubmission>();
const listenersByScope = new Map<string, Set<SettledListener>>();

function isAuthoritativeResolution(resolution: PendingCommandResolution): boolean {
  return resolution === "accepted" || resolution === "duplicate" || resolution === "authoritative";
}

function deliver(scopeKey: string, tracked: TrackedSubmission): void {
  const listeners = listenersByScope.get(scopeKey);
  if (!listeners || listeners.size === 0) return;
  // A settlement is consumed only once: after it is delivered to the currently mounted composer it is removed from the ledger.
  trackedByScope.delete(scopeKey);
  const submission = { commandId: tracked.commandId, text: tracked.text };
  for (const listener of listeners) listener(submission);
}

/**
 * Register a submission whose "body has been restored back to the draft, with the command still waiting for an authoritative conclusion".
 * Only the latest submission is kept per scope: if an earlier submission is still unsettled, its body has been overwritten or consumed by the later one.
 */
export function trackUnsettledComposerSubmission(
  scopeKey: string,
  submission: UnsettledComposerSubmission,
): void {
  trackedByScope.get(scopeKey)?.unsubscribe();
  const tracked: TrackedSubmission = {
    ...submission,
    settled: false,
    unsubscribe: () => undefined,
  };
  trackedByScope.set(scopeKey, tracked);
  tracked.unsubscribe = pendingCommandRegistry.subscribeResolution(
    submission.commandId,
    (resolution) => {
      if (trackedByScope.get(scopeKey) !== tracked) return;
      if (!isAuthoritativeResolution(resolution)) {
        // Explicit failure or discarded: the original text stays in the draft; unknown produces no settlement notice.
        trackedByScope.delete(scopeKey);
        return;
      }
      tracked.settled = true;
      deliver(scopeKey, tracked);
    },
  );
}

/**
 * Called after the composer refills the draft: if the submission of that scope has already been authoritatively taken over it is delivered synchronously, otherwise it waits for settlement.
 * Returns an unsubscribe function; it is cancelled on component unmount, and the submission in the ledger keeps waiting for the next mount.
 */
export function subscribeComposerSubmissionSettled(
  scopeKey: string,
  listener: SettledListener,
): () => void {
  const listeners = listenersByScope.get(scopeKey) ?? new Set<SettledListener>();
  listeners.add(listener);
  listenersByScope.set(scopeKey, listeners);
  const tracked = trackedByScope.get(scopeKey);
  if (tracked?.settled) deliver(scopeKey, tracked);
  return () => {
    const current = listenersByScope.get(scopeKey);
    current?.delete(listener);
    if (current?.size === 0) listenersByScope.delete(scopeKey);
  };
}
