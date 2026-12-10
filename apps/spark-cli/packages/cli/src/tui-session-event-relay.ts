// The TUI resident session event relay.
//
// A module of its own so that remount-on-app-switch can be unit-tested directly: buried in a tui-prompt-handler
// closure, it could only be verified with a whole set of app factory fakes, while a missed mount fails silently - after switching sessions the TUI never
// receives out-of-turn events (dwf progress, notification-driven turns) again, and the UI looks completely normal.
import type { SessionEvent } from "@spark/contracts";

/** Reads the subscription function from the runtime; returns undefined when unreadable (the capability is not on the static type surface). */
type SessionEventSubscriberReader = (
  runtime: unknown,
) => ((sink: { onSessionEvent: (event: SessionEvent) => void }) => () => void) | undefined;

interface TuiSessionEventRelay {
  /** Registers a sink; returns an unsubscribe. The first sink triggers the real attach. */
  addSink: (sink: (event: SessionEvent) => void) => () => void;
  /** Remounts after an app switch: detach the old first, then attach to the current runtime. No attach when there is no sink. */
  reattach: () => void;
  /** Tears down the current subscription (does not clear the sink registry). */
  detach: () => void;
  /** Whether currently attached (for tests and diagnostics). */
  isAttached: () => boolean;
}

export function createTuiSessionEventRelay(input: {
  /** Reads the current app runtime on each remount - a closure read, not a passed value, so it keeps up with replaceApp. */
  currentRuntime: () => unknown;
  readSubscriber: SessionEventSubscriberReader;
}): TuiSessionEventRelay {
  const sinks = new Set<(event: SessionEvent) => void>();
  let detachCurrent: (() => void) | undefined;

  const detach = (): void => {
    detachCurrent?.();
    detachCurrent = undefined;
  };

  const reattach = (): void => {
    detach();
    if (sinks.size === 0) return;
    const subscribe = input.readSubscriber(input.currentRuntime());
    detachCurrent = subscribe?.({
      onSessionEvent: (event) => {
        // Iterates the Set directly: JS Set iteration is safe against deletion-during-iteration (deleted unvisited entries are skipped),
        // so a sink unsubscribing inside the callback does not break this fan-out, and should not receive this item again.
        for (const sink of sinks) sink(event);
      },
    });
  };

  return {
    addSink: (sink) => {
      sinks.add(sink);
      if (sinks.size === 1) reattach();
      return () => {
        sinks.delete(sink);
        if (sinks.size === 0) detach();
      };
    },
    reattach,
    detach,
    isAttached: () => detachCurrent !== undefined,
  };
}
