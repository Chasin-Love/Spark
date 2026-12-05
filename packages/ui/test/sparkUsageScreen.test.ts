import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkDailyCaps, DEFAULT_USAGE_SETTINGS } from "../../../apps/spark-cli/packages/core/src/usage/spark-usage-ledger";
import { checkDailyCapsLite, loadUsageSettingsLite, readSparkUsageSummary, summarizeLedgerText } from "../../desktop/src/main/sparkUsageLedgerRead";
import { formatUsageCost } from "../src/settings/SparkUsageSetting";

const line = (o: object) => JSON.stringify(o);

describe("Spark model usage screen", () => {
  it("groups by day, provider and model; every provider is treated the same", () => {
    const text = [
      line({ day: "2026-11-29", provider: "local", model: "llama3", inputTokens: 10, outputTokens: 5, cachedTokens: 0, costUsd: 0 }),
      line({ day: "2026-11-29", provider: "local", model: "llama3", inputTokens: 1, outputTokens: 2, cachedTokens: 0, costUsd: 0 }),
      line({ day: "2026-11-28", provider: "paid", model: "m1", inputTokens: 100, outputTokens: 50, cachedTokens: 10, costUsd: 0.0007 }),
      line({ day: "2026-11-29", provider: "noprice", model: "m2", inputTokens: 3, outputTokens: 3, cachedTokens: 0, costUsd: null }),
    ].join("\n");
    const rows = summarizeLedgerText(text);
    expect(rows).toHaveLength(3);
    expect(rows[0]!.day).toBe("2026-11-29"); // newest day first
    const local = rows.find((r) => r.provider === "local")!;
    expect(local).toMatchObject({ calls: 2, inputTokens: 11, outputTokens: 7, costUsd: 0 });
    const np = rows.find((r) => r.provider === "noprice")!;
    expect(np.costUsd).toBeNull(); // unknown price is never turned into 0
    expect(np.unpricedCalls).toBe(1);
  });
  it("skips unreadable and malformed lines", () => {
    const rows = summarizeLedgerText(["{broken", "", line({ day: 5 }), line({ day: "d", provider: "p", model: "m", inputTokens: "x" })].join("\n"));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.inputTokens).toBe(0);
  });
  it("missing or empty ledger file is reported as empty, not as an error", () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-"));
    const env = { SPARK_DATA_BASE_DIR: dir } as NodeJS.ProcessEnv;
    expect(readSparkUsageSummary(env)).toMatchObject({ empty: true, rows: [] });
    const { mkdirSync } = require("node:fs") as typeof import("node:fs");
    mkdirSync(join(dir, ".spark", "v2"), { recursive: true });
    writeFileSync(join(dir, ".spark", "v2", "usage-ledger.jsonl"), line({ day: "d", provider: "p", model: "m", inputTokens: 1, outputTokens: 1, cachedTokens: 0, costUsd: 1.5 }) + "\n");
    const s = readSparkUsageSummary(env);
    expect(s.empty).toBe(false);
    expect(s.ledgerPath.endsWith("usage-ledger.jsonl")).toBe(true);
  });
  it("cost text: dash when unknown, plus sign when some calls had no price", () => {
    expect(formatUsageCost(null, 2)).toBe("-");
    expect(formatUsageCost(0, 0)).toBe("$0.00");
    expect(formatUsageCost(1.234, 0)).toBe("$1.23");
    expect(formatUsageCost(0.0007, 0)).toBe("$0.0007");
    expect(formatUsageCost(1, 1)).toBe("$1.00+");
  });

  it("daily-limit warnings: same result and wording as the core check, warnings only", () => {
    const day = "2026-11-29";
    const entries = [
      { ts: "t", day, provider: "paid", model: "m", inputTokens: 1, outputTokens: 1, cachedTokens: 0, tokenSource: "provider" as const, costUsd: 4.5, priceUnknown: false },
      { ts: "t", day, provider: "ollama", model: "q", inputTokens: 4_500_000, outputTokens: 600_000, cachedTokens: 0, tokenSource: "provider" as const, costUsd: 0, priceUnknown: false },
      { ts: "t", day, provider: "pricey", model: "m", inputTokens: 1, outputTokens: 1, cachedTokens: 0, tokenSource: "provider" as const, costUsd: 30, priceUnknown: false },
      { ts: "t", day: "2026-11-28", provider: "paid", model: "m", inputTokens: 1, outputTokens: 1, cachedTokens: 0, tokenSource: "provider" as const, costUsd: 999, priceUnknown: false },
    ];
    const text = entries.map((e) => JSON.stringify(e)).join("\n");
    const core = checkDailyCaps(DEFAULT_USAGE_SETTINGS, entries, day);
    const lite = checkDailyCapsLite(loadUsageSettingsLite({ SPARK_USAGE_SETTINGS_FILE: join(tmpdir(), "nope.json") } as NodeJS.ProcessEnv), text, day);
    expect(lite).toEqual(core);
    expect(lite.length).toBeGreaterThanOrEqual(3);
    expect(lite.some((w) => w.level === "over")).toBe(true);
    expect(lite.every((w) => !/blocked|refused/i.test(w.message))).toBe(true);
    expect(lite.find((w) => w.scope === "paid")?.level).toBe("warn");
  });
  it("unpriced provider with no own cap: reader and core give the same token warning", () => {
    const day = "2026-11-29";
    const e = { day, provider: "mystery", model: "m", inputTokens: 3_500_000, outputTokens: 0, cachedTokens: 0, costUsd: null, priceUnknown: true };
    const core = checkDailyCaps(DEFAULT_USAGE_SETTINGS, [e as never], day);
    const lite = checkDailyCapsLite(loadUsageSettingsLite({ SPARK_USAGE_SETTINGS_FILE: join(tmpdir(), "nope.json") } as NodeJS.ProcessEnv), JSON.stringify(e), day);
    expect(lite).toEqual(core);
    expect(lite).toHaveLength(1);
    expect(lite[0]!.message).toContain("token");
  });
  it("a broken settings file falls back to the defaults; a custom cap is used", () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-set-"));
    const f = join(dir, "s.json");
    writeFileSync(f, "{oops");
    expect(loadUsageSettingsLite({ SPARK_USAGE_SETTINGS_FILE: f } as NodeJS.ProcessEnv).dailyTotalUsdCap).toBe(25);
    writeFileSync(f, JSON.stringify({ dailyTotalUsdCap: 1, dailyUsdCaps: { paid: 2 } }));
    const s = loadUsageSettingsLite({ SPARK_USAGE_SETTINGS_FILE: f } as NodeJS.ProcessEnv);
    expect(s.dailyTotalUsdCap).toBe(1);
    expect(s.dailyUsdCaps).toEqual({ "*": 5, paid: 2 });
  });
  it("the summary carries warnings (empty list when there is nothing to warn about)", () => {
    const dir = mkdtempSync(join(tmpdir(), "usage-sum-"));
    expect(readSparkUsageSummary({ SPARK_DATA_BASE_DIR: dir } as NodeJS.ProcessEnv).warnings).toEqual([]);
  });
});
