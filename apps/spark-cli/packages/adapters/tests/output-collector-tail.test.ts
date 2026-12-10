/**
 * Request-level tail (`ExecutionOutputLimit.tailBytes` -> `ExecutionStreamResult.tail`).
 *
 * The consumer is the `world.run(..., { output: { tail: n } })` of dwf: what it wants is unlimited total output, keeping only the last n
 * bytes. So three things are pinned here: the tail and inline truncation do not affect each other; the process reads to exit as usual and does not
 * fail because of inline truncation; without the request, the `tail` field does not appear (the result shape of old callers is unchanged).
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NodeExecutionAdapter } from "../src/exec/index.js";
import { OutputCollector } from "../src/exec/output-collector.js";

function collector(options: { maxInlineBytes: number; requestedTailBytes?: number }) {
  return new OutputCollector({
    maxInlineBytes: options.maxInlineBytes,
    maxPersistedBytes: 0,
    legacyOutputEncoding: null,
    maxTailBytes: 0,
    persistOutput: "none",
    requestedTailBytes: options.requestedTailBytes,
  });
}

describe("OutputCollector — requested tail", () => {
  it("keeps the last n bytes across many chunks, independent of the inline cap", () => {
    const out = collector({ maxInlineBytes: 0, requestedTailBytes: 5 });
    for (const piece of ["abc", "defg", "", "hijklmnop", "q"]) out.append(Buffer.from(piece));
    const result = out.result();
    expect(result).toMatchObject({ text: "", bytes: 17, truncated: true, tail: "mnopq" });
  });

  it("returns the whole stream when it is shorter than n", () => {
    const out = collector({ maxInlineBytes: 0, requestedTailBytes: 64 });
    out.append(Buffer.from("short"));
    expect(out.result().tail).toBe("short");
  });

  it("cuts a single chunk larger than n", () => {
    const out = collector({ maxInlineBytes: 0, requestedTailBytes: 3 });
    out.append(Buffer.from("0123456789"));
    expect(out.result().tail).toBe("789");
  });

  it("is an empty string for an empty stream when requested", () => {
    expect(collector({ maxInlineBytes: 0, requestedTailBytes: 8 }).result().tail).toBe("");
  });

  it("leaves the result shape unchanged when no tail was requested", () => {
    const out = collector({ maxInlineBytes: 16 });
    out.append(Buffer.from("hello"));
    expect(out.result()).not.toHaveProperty("tail");
  });
});

describe("NodeExecutionAdapter — requested tail", () => {
  it("runs a large-output process to exit with no inline text and the tail of each stream", async () => {
    const root = await mkdtemp(join(tmpdir(), "forge-exec-tail-"));
    const adapter = new NodeExecutionAdapter({ outputRootDir: root });
    try {
      // 1 MiB of stdout plus a tail marker, same for stderr, then a non-zero exit: with inline at 0, the tail can only come from tail.
      const script = [
        "process.stdout.write('x'.repeat(1024 * 1024) + 'OUT-END');",
        "process.stderr.write('y'.repeat(1024 * 1024) + 'ERR-END');",
        "process.exitCode = 3;",
      ].join("");
      const result = await adapter.run({
        command: { mode: "argv", file: process.execPath, args: ["-e", script] },
        outputLimit: { maxInlineBytes: 0, tailBytes: 7 },
      });
      expect(result.status).toBe("failed");
      expect(result.error).toBeUndefined();
      expect(result.exitCode).toBe(3);
      expect(result.stdout).toMatchObject({ text: "", truncated: true, tail: "OUT-END" });
      expect(result.stdout.bytes).toBe(1024 * 1024 + 7);
      expect(result.stderr).toMatchObject({ text: "", truncated: true, tail: "ERR-END" });
    } finally {
      await adapter.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
