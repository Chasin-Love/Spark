/** The Host's in-flight send barrier; accepted input and commandId idempotency are still managed by the CLI. */
export function createBotTopicAdmission() {
  const versions = new Map<string, number>();
  const tails = new Map<string, Promise<void>>();
  const capture = (key: string) => versions.get(key) ?? 0;

  return {
    capture,
    async invalidate(key: string): Promise<void> {
      // First invalidate preparation that has not been sent yet, then wait for already-sent commands to close out.
      // If it returned directly, an old command waiting for connection/context inside the Agent might be sent only after the cancellation completes.
      versions.set(key, capture(key) + 1);
      await tails.get(key);
    },
    async run<T>(key: string, version: number, send: () => Promise<T>): Promise<T> {
      const previous = tails.get(key);
      let release!: () => void;
      const tail = new Promise<void>((resolve) => {
        release = resolve;
      });
      tails.set(key, tail);
      try {
        await previous;
        if (version !== capture(key))
          throw new Error("Topic input was cancelled during preparation");
        return await send();
      } finally {
        release();
        if (tails.get(key) === tail) tails.delete(key);
      }
    },
  };
}
