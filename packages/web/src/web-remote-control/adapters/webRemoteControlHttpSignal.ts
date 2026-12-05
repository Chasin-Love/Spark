/** cancellation resources for one HTTP request; the caller must finish reading the body inside the callback. */
export async function withWebRemoteControlHttpSignal<T>(
  signal: AbortSignal,
  request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (signal.aborted) throw signal.reason ?? new DOMException("Request aborted", "AbortError");

  // old browsers lack AbortSignal.any/timeout and would throw before fetch, then keep reconnecting.
  // merge cancellation and deadline with a basic AbortController, scoped to the full body, adding no connection state.
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(
    () => controller.abort(new DOMException("Request timed out", "TimeoutError")),
    15_000,
  );
  try {
    return await request(controller.signal);
  } catch (error) {
    // the HTTP status can be rejected before the body ends; the deadline can be lifted only after the unread body is released.
    controller.abort();
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}
