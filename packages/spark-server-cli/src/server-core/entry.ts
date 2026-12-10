import { runServerCore } from "./core.js";

const generation = Number(process.argv[2] ?? 0);
void runServerCore(generation).catch((error: unknown) => {
  // same reasoning as core.ts's shutdown path - a startup failure usually happens after services are partially initialized
  // (SQLite, intervals etc. still holding event-loop handles), and setting exitCode alone would leave the process
  // hanging; Supervisor, seeing no exit event, would not apply crash backoff, and the state would stick at starting forever.
  // exit explicitly after the fatal message is sent (or there is no IPC channel).
  const exit = (): void => process.exit(1);
  if (typeof process.send !== "function" || process.connected === false) {
    exit();
    return;
  }
  try {
    process.send(
      { type: "fatal", message: error instanceof Error ? error.message : String(error) },
      exit,
    );
  } catch {
    // the parent may drop IPC at the same moment the startup fails; never wait for a fatal callback that will never arrive.
    exit();
  }
});
