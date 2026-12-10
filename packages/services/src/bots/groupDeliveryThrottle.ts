/** Group messages share the send quota; only send time is reserved, and no task input is saved or executed. */
export function createGroupDeliveryThrottle() {
  const nextSendAt = new Map<string, number>();
  return async (chatKey: string): Promise<void> => {
    const now = Date.now();
    const at = Math.max(now, nextSendAt.get(chatKey) ?? now);
    nextSendAt.set(chatKey, at + 250);
    if (at > now) await new Promise<void>((resolve) => setTimeout(resolve, at - now));
    // An idle key is not resident; a later call that already has a reservation must not clear its quota.
    if ((nextSendAt.get(chatKey) ?? 0) <= Date.now()) nextSendAt.delete(chatKey);
  };
}
