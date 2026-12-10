import { SqliteSessionStore } from "../../src/storage/session-store/sqlite-session-store.js";

process.once("message", async (input: { dbPath: string; stopAt: "committing" | "ready" }) => {
  await SqliteSessionStore.openStartup(
    { dbPath: input.dbPath },
    {
      onProgress: async (progress) => {
        if (progress.phase !== input.stopAt) return;
        process.send?.({ type: "barrier" });
        // Keeps the IPC connected so the parent can terminate this child at a real transaction boundary.
        await new Promise<void>(() => {
          process.on("message", () => {});
        });
      },
    },
  );
});
process.send?.({ type: "listening" });
