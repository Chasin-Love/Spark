import { useCallback, useEffect, useRef, useState } from "react";

export const MODEL_PROVIDER_TEXT_IDLE_TRIGGER_MS = 1_200;

/**
 * The "run after typing stops" scheduler shared by Provider text saving and Model Config Resolution.
 * A new input replaces only the timer that has not yet run; blur/Enter/save run the same action immediately through flush.
 */
export function useIdleTrigger<TResult>(
  action: () => TResult | Promise<TResult>,
  delayMs = MODEL_PROVIDER_TEXT_IDLE_TRIGGER_MS,
) {
  const actionRef = useRef(action);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scheduled, setScheduled] = useState(false);
  actionRef.current = action;

  const cancel = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
    setScheduled(false);
  }, []);

  const flush = useCallback(async (): Promise<TResult> => {
    cancel();
    return actionRef.current();
  }, [cancel]);

  const schedule = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setScheduled(true);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setScheduled(false);
      // Failures of Idle actions are presented explicitly by the owning form at the next blur/save; the timer itself must not produce
      // an unhandled rejection, otherwise one parse failure would pollute the whole Renderer debug chain.
      try {
        void Promise.resolve(actionRef.current()).catch(() => undefined);
      } catch {
        // A sync failure is also left for the owning form to present on an explicit flush.
      }
    }, delayMs);
  }, [delayMs]);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
    },
    [],
  );

  return { cancel, flush, schedule, scheduled } as const;
}
