import { Readable } from "node:stream";
import type { RunContext } from "@spark/shared-types";

export const createCapturedStdout = () => {
  let output = "";
  return {
    output: () => output,
    stream: {
      isTTY: false,
      write: (chunk: string | Uint8Array): boolean => {
        output += typeof chunk === "string" ? chunk : chunk.toString();
        return true;
      },
    } as unknown as NodeJS.WriteStream,
  };
};

/**
 * RunContext of the child-process context: stdin must be a **real** Readable (childMain builds readline on it,
 * and the `{ isTTY: false }` fake stdin in cli.unit.test.ts makes readline throw directly).
 * Here an empty stream with immediate EOF: the script of this case sends no ask, so the parent has no response to feed.
 */
export const createChildContext = (
  argv: string[],
): { ctx: RunContext; stdout: () => string; stderr: () => string } => {
  const stdout = createCapturedStdout();
  const stderr = createCapturedStdout();
  return {
    ctx: {
      argv,
      stderr: stderr.stream,
      stdin: Readable.from([]) as unknown as NodeJS.ReadStream,
      stdout: stdout.stream,
    },
    stdout: stdout.output,
    stderr: stderr.output,
  };
};
