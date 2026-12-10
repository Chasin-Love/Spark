import { describe, expect, it } from "vitest";
import { buildLedgerEntry, DEFAULT_USAGE_SETTINGS, summarizeLedger } from "../../../apps/spark-cli/packages/core/src/usage/spark-usage-ledger.js";
import { summarizeLedgerText } from "../../desktop/src/main/sparkUsageLedgerRead.js";
import { formatEstimatedCost } from "@/settings/SparkUsageSetting.js";

const T = { input: 1_000_000, output: 1_000_000, cached: 0 };
describe("v116 item 36 estimated cost for free / local models", () => {
  it("a local qwen call gets an estimate and still has no real cost", () => {
    const e = buildLedgerEntry(DEFAULT_USAGE_SETTINGS, { provider: "ollama", model: "qwen3.5:2b", inputTokens: 1_000_000, outputTokens: 1_000_000 });
    expect(e.costUsd).toBeNull();
    expect(e.estimatedUsd).toBeCloseTo(0.5, 6);
    expect(e.estimateBasis).toContain("alibabacloud.com");
  });
  it("a local model with no known official price shows tokens only", () => {
    const e = buildLedgerEntry(DEFAULT_USAGE_SETTINGS, { provider: "ollama", model: "mystery:7b", inputTokens: 10, outputTokens: 10 });
    expect(e.estimatedUsd).toBeNull();
    expect(formatEstimatedCost(e.estimatedUsd)).toContain("tokens only");
  });
  it("a paid key with a real price gets no estimate and no label", () => {
    const settings = { ...DEFAULT_USAGE_SETTINGS, prices: { "acme/big": { inputPerM: 1, outputPerM: 2 } } };
    const e = buildLedgerEntry(settings, { provider: "acme", model: "big", ...{ inputTokens: T.input, outputTokens: T.output } });
    expect(e.costUsd).toBeCloseTo(3, 6);
    expect(e.estimatedUsd).toBeUndefined();
  });
  it("an unpriced paid provider is not called free", () => {
    const e = buildLedgerEntry(DEFAULT_USAGE_SETTINGS, { provider: "alibaba", model: "qwen3.5-flash", inputTokens: 5, outputTokens: 5 });
    expect(e.estimatedUsd).toBeUndefined();
  });
  it("the money caps never see the estimate, and the screen groups it", () => {
    const e = buildLedgerEntry(DEFAULT_USAGE_SETTINGS, { provider: "ollama", model: "qwen3.5:2b", inputTokens: 1000, outputTokens: 1000 });
    const rows = summarizeLedger([e]);
    expect(rows[0]!.estimatedUsd).toBeGreaterThan(0);
    expect(rows[0]!.costUsd).toBeNull();
    const desk = summarizeLedgerText(JSON.stringify(e) + "\n");
    expect(desk[0]!.estimatedUsd).toBeGreaterThan(0);
    expect(formatEstimatedCost(desk[0]!.estimatedUsd)).toContain("you paid 0");
  });
});
