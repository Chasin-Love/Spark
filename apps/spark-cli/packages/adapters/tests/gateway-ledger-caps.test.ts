import { describe, expect, it } from "vitest";
import { DEFAULT_CAPS, checkCaps } from "../src/gateway/caps.js";
import { UsageLedger, localDay } from "../src/gateway/ledger.js";
import { estimateCostUsd, lookupPrice } from "../src/gateway/pricing.js";

const at = new Date(2026, 10, 30, 12, 0, 0);
const day = localDay(at);

describe("gateway pricing", () => {
  it("longest prefix wins and cost math uses cached rate", () => {
    const { price, unknown } = lookupPrice("anthropic", "sonnet-5.5");
    expect(unknown).toBe(false);
    expect(estimateCostUsd(price, { inputTokens: 1_000_000, outputTokens: 100_000, cachedTokens: 500_000 })).toBeCloseTo(0.5 * 2 + 0.5 * 0.1 + 0.1 * 10, 6);
  });
  it("unknown paid model is billed at the highest listed price and flagged; free is zero", () => {
    const u = lookupPrice("acme", "mystery");
    expect(u.unknown).toBe(true);
    expect(u.price.outputPerM).toBe(40);
    expect(lookupPrice("ollama", "llama3").price.outputPerM).toBe(0);
  });
});

describe("gateway ledger and caps", () => {
  it("records every call including free ones and marks estimated counts", () => {
    const l = new UsageLedger(":memory:");
    l.record({ provider: "ollama", model: "llama3", inputTokens: 1000, outputTokens: 500, tokenSource: "estimated", at });
    const e = l.record({ provider: "anthropic", model: "sonnet-5.5", inputTokens: 1_000_000, outputTokens: 0, tokenSource: "provider", at });
    expect(e.costUsd).toBeCloseTo(2, 6);
    const csv = l.exportCsv();
    expect(csv).toContain("ollama,llama3,1000,500,0,estimated,0,0");
    expect(csv.split("\n")).toHaveLength(4);
  });
  it("warns at 80 percent and stops at 100 percent per provider", () => {
    const l = new UsageLedger(":memory:");
    l.record({ provider: "openai", model: "gpt-6.2-sol", inputTokens: 0, outputTokens: 800_000, tokenSource: "provider", at }); // $8 of $10
    expect(checkCaps(l, "openai", day, undefined).status).toBe("warn");
    l.record({ provider: "openai", model: "gpt-6.2-sol", inputTokens: 0, outputTokens: 200_000, tokenSource: "provider", at }); // $10
    const d = checkCaps(l, "openai", day, undefined);
    expect(d.status).toBe("stop");
    expect(d.allowed).toBe(false);
    expect(d.message).toContain("Daily limit reached");
  });
  it("the total paid cap stops a provider that is under its own cap", () => {
    const l = new UsageLedger(":memory:");
    l.record({ provider: "anthropic", model: "opus", inputTokens: 0, outputTokens: 700_000, tokenSource: "provider", at }); // $14
    l.record({ provider: "openai", model: "gpt-6.2-sol", inputTokens: 0, outputTokens: 900_000, tokenSource: "provider", at }); // $9
    l.record({ provider: "kimi", model: "k3.1", inputTokens: 0, outputTokens: 190_000, tokenSource: "provider", at }); // $1.9, total 24.9
    expect(checkCaps(l, "newpaid", day, undefined).status).toBe("warn");
    l.record({ provider: "kimi", model: "k3.1", inputTokens: 0, outputTokens: 20_000, tokenSource: "provider", at }); // 25.1
    expect(checkCaps(l, "kimi", day, undefined).status).toBe("stop");
  });
  it("free providers are capped by tokens, a new day starts clean, and warn-only mode never blocks", () => {
    const l = new UsageLedger(":memory:");
    l.record({ provider: "ollama", model: "x", inputTokens: 5_000_000, outputTokens: 0, tokenSource: "estimated", at });
    expect(checkCaps(l, "ollama", day, undefined).status).toBe("stop");
    expect(checkCaps(l, "ollama", day, undefined).allowed).toBe(true); // free providers only warn
    expect(checkCaps(l, "ollama", "2026-12-01", undefined).status).toBe("ok");
    expect(checkCaps(l, "ollama", day, undefined, { ...DEFAULT_CAPS, enforcement: "warn" }).allowed).toBe(true);
  });
  it("per-request output ceiling is applied", () => {
    const l = new UsageLedger(":memory:");
    expect(checkCaps(l, "kimi", day, 1_000_000).maxOutputTokens).toBe(32_000);
    expect(checkCaps(l, "kimi", day, 100).maxOutputTokens).toBe(100);
  });
});
