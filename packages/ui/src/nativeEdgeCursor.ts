/**
 * Native cursor feed (window content coordinates). Main polls the real cursor, because Electron sends no pointer
 * events to the page over drag regions. That lets an edge strip be a window-drag area AND a hover trigger,
 * the way Zen's compact mode behaves (behaviour idea only; Zen is MPL-2.0 and none of its code is used here).
 */
import { useSyncExternalStore } from "react";

export interface NativeEdgeCursor {
  x: number;
  y: number;
  inside: boolean;
}

type Listener = (cursor: NativeEdgeCursor) => void;
const listeners = new Set<Listener>();

let nativeFeedAvailable = false;
const availabilityListeners = new Set<() => void>();
/** True when main provides the native cursor feed (drag regions and edge strips then still report hover).
 *  v15: only flipped on by the first real cursor event, so a stale preload/main without the feed keeps the
 *  pointer-event fallback strips alive instead of leaving the edge triggers dead. */
export function setNativeEdgeCursorAvailable(value: boolean) {
  if (nativeFeedAvailable === value) return;
  nativeFeedAvailable = value;
  availabilityListeners.forEach((listener) => listener());
}
export function isNativeEdgeCursorAvailable(): boolean {
  return nativeFeedAvailable;
}
function subscribeAvailability(listener: () => void) {
  availabilityListeners.add(listener);
  return () => {
    availabilityListeners.delete(listener);
  };
}
/** Reactive version of isNativeEdgeCursorAvailable, so fallback strips unmount once the real feed arrives. */
export function useNativeEdgeCursorAvailable(): boolean {
  return useSyncExternalStore(
    subscribeAvailability,
    () => nativeFeedAvailable,
    () => false,
  );
}

export function emitNativeEdgeCursor(cursor: NativeEdgeCursor) {
  listeners.forEach((listener) => listener(cursor));
}

export function onNativeEdgeCursor(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
