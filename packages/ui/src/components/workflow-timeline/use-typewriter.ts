import { useEffect, useRef, useState } from "react";

/**
 * The draft's pen.
 *
 * The model's script arrives in chunks, and what the scanner sees are jumps: a whole `phase("implement")` in one delta, sometimes
 * two phases together. The pen turns jumps back into writing: one station at a time, `PEN_MS` per character, pausing `PEN_GAP_MS` after finishing a station
 * before revealing the next - a station the pen has not reached is not yet on the rail, even if the scanner already knows it. When a name grows longer mid-write (the unclosed
 * `phase("ver` gets more characters) the pen keeps writing; when a name gets shorter or its prefix changes (should not happen, but streaming must be robust) it backs up to the common prefix.
 *
 * `names` is the scanner's current sequence of station names; undefined means not a draft, and the hook is silent. Timing recognizes only **content** changes
 * (keyed by content), so a script that swaps in a new array with every chunk does not interrupt a pen in progress.
 * Under `prefers-reduced-motion: reduce` a whole station is written at once (stations are still revealed one by one, just not character by character).
 *
 * Revision (root cause of the GUI crash React #185):
 * the pen reveals only when **there is a station to reveal**. Without looking at the station count, "reveal immediately when there are no stations yet" meant that an empty draft (the script's opening `meta`
 * has not yet reached the first `phase(`) would reveal a nonexistent station, be clipped back to 0 the next round, reveal again... an infinite setState in an effect.
 * The spinning itself only burns CPU, but it leaves React with a pending update forever; once projection frames pile up into dozens of consecutive
 * synchronous commits, the nested-update count passes 50, React throws #185, and the whole chat area is taken over by the error boundary.
 */
export const PEN_MS = 24;
export const PEN_GAP_MS = 120;

export interface TypewriterState {
  /** The number of revealed stations (stations the pen has reached); later stations are not yet on the rail. */
  visible: number;
  /** The number of characters written for each revealed station. */
  shown: readonly number[];
  /** The pen caught up with the stream (no characters to write, no station to reveal): the cursor blinks. */
  idle: boolean;
}

interface PenState {
  visible: number;
  shown: number[];
}

const SILENT: TypewriterState = { idle: false, shown: [], visible: 0 };

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i;
}

/** When a station name changes (gets shorter / prefix changes / fewer stations) back the pen up to a position that still holds; unchanged returns as-is. */
function reconcile(
  state: PenState,
  names: readonly string[],
  previous: readonly string[],
): PenState {
  const visible = Math.min(state.visible, names.length);
  let changed = visible !== state.visible;
  const shown = state.shown.slice(0, visible).map((count, i) => {
    const next = Math.min(count, commonPrefix(previous[i] ?? "", names[i]!));
    if (next !== count) changed = true;
    return next;
  });
  return changed ? { shown, visible } : state;
}

/**
 * The characters written for each revealed station. Under reduced-motion a whole station counts as written, **derived at render time** rather than setState another round in an effect:
 * station names grow with every delta, and that setState in an effect would land exactly in the projection frame's synchronous commit, adding one to the nested-update count
 * every frame.
 */
function shownOf(state: PenState, names: readonly string[], reduced: boolean): readonly number[] {
  return reduced ? state.shown.map((_, i) => names[i]?.length ?? 0) : state.shown;
}

export function useTypewriter(names: readonly string[] | undefined): TypewriterState {
  const [state, setState] = useState<PenState>({ shown: [], visible: 0 });
  // The separator is NUL (it never appears in station names), so ["a b"] and ["a", "b"] do not collide into the same key. The source cannot contain a
  // raw NUL byte, or git treats the whole file as binary; changed to an escape spelling, content unchanged.
  const key = names?.join("\u0000");
  const namesRef = useRef<readonly string[]>([]);
  const lastRef = useRef<readonly string[]>([]);
  if (names !== undefined) namesRef.current = names;

  useEffect(() => {
    if (key === undefined) return undefined;
    const current = namesRef.current;
    const previous = lastRef.current;
    lastRef.current = current;
    const pen = reconcile(state, current, previous);
    if (pen !== state) {
      setState(pen);
      return undefined;
    }
    const reduced = prefersReducedMotion();
    const at = pen.visible - 1;
    const target = at >= 0 ? current[at]! : undefined;
    const written = target === undefined ? 0 : (shownOf(pen, current, reduced)[at] ?? 0);
    if (target !== undefined && written < target.length) {
      // Write the current station character by character (under reduced-motion `written` is already the whole station, and never gets here).
      const timer = setTimeout(() => {
        const shown = pen.shown.slice();
        shown[at] = written + 1;
        setState({ shown, visible: pen.visible });
      }, PEN_MS);
      return () => clearTimeout(timer);
    }
    // The current station is finished (or there is no station yet): **reveal only if there is a next station** - an empty draft does nothing.
    if (current.length <= pen.visible) return undefined;
    const reveal = () => setState({ shown: [...pen.shown, 0], visible: pen.visible + 1 });
    if (target === undefined) {
      reveal();
      return undefined;
    }
    const timer = setTimeout(reveal, PEN_GAP_MS);
    return () => clearTimeout(timer);
  }, [key, state]);

  if (names === undefined) return SILENT;
  const shown = shownOf(state, names, prefersReducedMotion());
  const at = state.visible - 1;
  const idle = at >= 0 && state.visible === names.length && (shown[at] ?? 0) >= names[at]!.length;
  return { idle, shown, visible: state.visible };
}
