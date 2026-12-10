import { Console } from "node:console";

/**
 * Installs a console output boundary for CLIs that own stdout exclusively (stdio protocol / TUI).
 *
 * The stdout of app-server/agent-server can only carry Spark Protocol NDJSON frames, but third-party
 * SDKs may write plain text via console.*. Without separating the output before loading these dependencies,
 * any log line would be parsed as JSON by the Host, or directly overwrite the TUI screen at the current cursor.
 */
export function installStderrConsoleBoundary(stderr: NodeJS.WritableStream): () => void {
  const originalConsole = globalThis.console;
  globalThis.console = new Console({ stdout: stderr, stderr });

  let restored = false;
  return () => {
    if (restored) return;
    restored = true;
    globalThis.console = originalConsole;
  };
}
