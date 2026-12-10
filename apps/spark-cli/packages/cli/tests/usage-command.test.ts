import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// The built core dist may predate this export, so the test uses the core source file directly.
vi.mock("@spark/core", async () => await import("../../core/src/usage/spark-usage-ledger.ts"));

import { runUsageCommand } from "../src/usage-command.js";

function ctx() {
  let out = "";
  let err = "";
  return {
    ctx: { stdout: { write: (t: string) => ((out += t), true) }, stderr: { write: (t: string) => ((err += t), true) } } as never,
    out: () => out,
    err: () => err,
  };
}

describe("spark usage command", () => {
  const base = mkdtempSync(join(tmpdir(), "spark-usage-"));
  mkdirSync(join(base, ".spark", "v2"), { recursive: true });
  const env = { SPARK_DATA_BASE_DIR: base };

  it("says so when nothing is recorded", () => {
    const c = ctx();
    expect(runUsageCommand(c.ctx, [], env)).toBe(0);
    expect(c.out()).toContain("No model calls recorded yet");
  });

  it("prints a summary and CSV from the local ledger, and rejects other arguments", () => {
    const entry = { ts: "2026-11-29T10:00:00Z", day: "2026-11-29", provider: "ollama", model: "llama", inputTokens: 5, outputTokens: 7, cachedTokens: 0, tokenSource: "provider", costUsd: null, priceUnknown: true };
    writeFileSync(join(base, ".spark", "v2", "usage-ledger.jsonl"), JSON.stringify(entry) + "\n");
    const s = ctx();
    expect(runUsageCommand(s.ctx, ["summary"], env)).toBe(0);
    expect(s.out()).toContain("ollama/llama");
    expect(s.out()).toContain("price unknown");
    const c = ctx();
    expect(runUsageCommand(c.ctx, ["csv"], env)).toBe(0);
    expect(c.out()).toContain("2026-11-29,ollama,llama,1,5,7,0,,1");
    const bad = ctx();
    expect(runUsageCommand(bad.ctx, ["nope"], env)).toBe(2);
    expect(bad.err()).toContain("Usage: spark usage");
  });
});
