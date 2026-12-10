import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_USAGE_SETTINGS,
  buildLedgerEntry,
  checkDailyCaps,
  estimateCostUsd,
  ledgerSummaryToCsv,
  readLedger,
  summarizeLedger,
  recordLedgerEntry,
} from "../src/usage/spark-usage-ledger.js";

const settings = {
  ...DEFAULT_USAGE_SETTINGS,
  prices: { "paid/m1": { inputPerM: 2, outputPerM: 10, cachedPerM: 0.1 }, "free/m": { inputPerM: 0, outputPerM: 0 } },
};
const day = new Date("2026-11-29T10:00:00Z");

describe("item 4 usage ledger", () => {
  it("estimates cost with cached tokens at the cached rate", () => {
    expect(estimateCostUsd(settings, "paid", "m1", { input: 1_000_000, output: 100_000, cached: 500_000 })).toBeCloseTo(0.5 * 2 + 0.5 * 0.1 + 0.1 * 10, 6);
    expect(estimateCostUsd(settings, "nobody", "x", { input: 1, output: 1, cached: 0 })).toBeNull();
  });
  it("buckets entries by the local calendar day, so caps reset at local midnight", () => {
    const local = new Date(2026, 0, 2, 0, 30); // 00:30 local on Jan 2 in any timezone
    const e = buildLedgerEntry(settings, { provider: "paid", model: "m1", inputTokens: 1, outputTokens: 1, now: local });
    expect(e.day).toBe("2026-01-02");
  });
  it("marks unknown price and estimated tokens, and counts local models", () => {
    const e = buildLedgerEntry(settings, { provider: "ollama", model: "llama", now: day });
    expect(e).toMatchObject({ priceUnknown: true, costUsd: null, tokenSource: "estimated", provider: "ollama" });
    const r = buildLedgerEntry(settings, { provider: "paid", model: "m1", inputTokens: 10, outputTokens: 5, now: day });
    expect(r.tokenSource).toBe("provider");
  });
  it("writes an owner-only file and returns warnings, never throws", () => {
    const dir = mkdtempSync(join(tmpdir(), "ledger-"));
    const file = join(dir, "l.jsonl");
    const big = buildLedgerEntry(settings, { provider: "paid", model: "m1", inputTokens: 0, outputTokens: 450_000, now: day });
    const w = recordLedgerEntry(big, { file, settings });
    expect(readLedger(file)).toHaveLength(1);
    expect(w.some((x) => x.level === "warn" && x.scope === "paid")).toBe(true);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
    expect(readFileSync(file, "utf8").endsWith("\n")).toBe(true);
    expect(recordLedgerEntry(big, { file: join(file, "sub", "x.jsonl"), settings })).toEqual([]);
  });
  it("free providers get a token warning, over the limit says nothing was stopped", () => {
    const e = buildLedgerEntry(settings, { provider: "free", model: "m", inputTokens: 3_500_000, outputTokens: 0, now: day });
    const w = checkDailyCaps(settings, [e], e.day);
    expect(w[0]!.level).toBe("over");
    expect(w[0]!.message).toContain("Nothing was stopped");
  });
  it("a provider with no price data and no own cap still gets a token warning (uses the * cap)", () => {
    const e = buildLedgerEntry(settings, { provider: "mystery", model: "m", inputTokens: 3_500_000, outputTokens: 0, now: day });
    expect(e.costUsd).toBeNull();
    const w = checkDailyCaps(settings, [e], e.day);
    expect(w).toHaveLength(1);
    expect(w[0]!.level).toBe("over");
    expect(w[0]!.message).toContain("token");
  });
  it("summarises by day, provider and model and exports CSV with blank cost for unknown prices", () => {
    const a = buildLedgerEntry(settings, { provider: "paid", model: "m1", inputTokens: 1_000_000, outputTokens: 0, now: day });
    const b = buildLedgerEntry(settings, { provider: "paid", model: "m1", inputTokens: 1_000_000, outputTokens: 0, now: day });
    const c = buildLedgerEntry(settings, { provider: "ollama", model: "=evil", now: day });
    const rows = summarizeLedger([a, b, c]);
    expect(rows).toHaveLength(2);
    const paid = rows.find((r) => r.provider === "paid")!;
    expect(paid).toMatchObject({ calls: 2, inputTokens: 2_000_000, unpricedCalls: 0 });
    expect(paid.costUsd).toBeCloseTo(4, 6);
    const local = rows.find((r) => r.provider === "ollama")!;
    expect(local).toMatchObject({ calls: 1, costUsd: null, unpricedCalls: 1 });
    const csv = ledgerSummaryToCsv(rows);
    expect(csv.split("\n")[0]).toBe("day,provider,model,calls,input_tokens,output_tokens,cached_tokens,cost_usd,unpriced_calls");
    expect(csv).toContain("'=evil");
    expect(csv).toMatch(/ollama,'=evil,1,\d+,\d+,\d+,,1/u);
  });
});

import { checkMoneyCapBeforeCall } from "../src/usage/spark-usage-ledger.js";

describe("money cap hard stop (before a call)", () => {
  const mk = (provider: string, costUsd: number | null) =>
    ({ ts: "t", day: "2026-12-01", provider, model: "m", inputTokens: 1, outputTokens: 1, cachedTokens: 0, tokenSource: "provider", costUsd, priceUnknown: costUsd === null }) as const;
  const s = { ...DEFAULT_USAGE_SETTINGS, dailyUsdCaps: { "*": 5, openai: 10 }, dailyTotalUsdCap: 12 };
  it("blocks a paid provider at 100 percent of its cap", () => {
    expect(checkMoneyCapBeforeCall(s, [mk("openai", 10)], "2026-12-01", "openai").blocked).toBe(true);
    expect(checkMoneyCapBeforeCall(s, [mk("openai", 9.99)], "2026-12-01", "openai").blocked).toBe(false);
  });
  it("blocks on the total paid cap", () => {
    const rows = [mk("openai", 7), mk("kimi", 5)];
    expect(checkMoneyCapBeforeCall(s, rows, "2026-12-01", "kimi").blocked).toBe(true);
  });
  it("never blocks free, local, unpriced providers or other days", () => {
    expect(checkMoneyCapBeforeCall(s, [mk("ollama", 0)], "2026-12-01", "ollama").blocked).toBe(false);
    expect(checkMoneyCapBeforeCall(s, [mk("x", null)], "2026-12-01", "x").blocked).toBe(false);
    expect(checkMoneyCapBeforeCall(s, [mk("openai", 50)], "2026-12-02", "openai").blocked).toBe(false);
  });
});
