// Spark "Model usage" screen: reads the local usage ledger (owner-only JSONL) and groups it. Read only, never sends anything out.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SparkUsageSummary, SparkUsageSummaryRow, SparkUsageWarning } from "@spark/shared";

export function sparkUsageLedgerPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env["SPARK_DATA_BASE_DIR"] || homedir(), ".spark", "v2", "usage-ledger.jsonl");
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Group ledger lines by day, provider and model. Unreadable lines are skipped. Every provider is treated the same way. */
export function summarizeLedgerText(text: string): SparkUsageSummaryRow[] {
  const rows = new Map<string, SparkUsageSummaryRow>();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (typeof e["day"] !== "string" || typeof e["provider"] !== "string" || typeof e["model"] !== "string") continue;
    const key = `${e["day"]}\u0000${e["provider"]}\u0000${e["model"]}`;
    const row =
      rows.get(key) ??
      ({ day: e["day"], provider: e["provider"], model: e["model"], calls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: null, unpricedCalls: 0 } as SparkUsageSummaryRow);
    row.calls += 1;
    row.inputTokens += num(e["inputTokens"]);
    row.outputTokens += num(e["outputTokens"]);
    row.cachedTokens += num(e["cachedTokens"]);
    if (typeof e["costUsd"] === "number") row.costUsd = (row.costUsd ?? 0) + e["costUsd"];
    else row.unpricedCalls += 1;
    if (typeof e["estimatedUsd"] === "number") {
      row.estimatedUsd = (row.estimatedUsd ?? 0) + e["estimatedUsd"];
      if (typeof e["estimateBasis"] === "string") row.estimateBasis = e["estimateBasis"];
    } else if (e["estimatedUsd"] === null && row.estimatedUsd === undefined) {
      // A free / local call with no known official price: the row shows tokens only.
      row.estimatedUsd = null;
    }
    rows.set(key, row);
  }
  return [...rows.values()].sort(
    (a, b) => b.day.localeCompare(a.day) || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model),
  );
}

export interface UsageSettingsLite {
  dailyUsdCaps: Record<string, number>;
  dailyTotalUsdCap: number;
  dailyFreeTokenCaps: Record<string, number>;
  warnAtFraction: number;
}

const DEFAULT_SETTINGS: UsageSettingsLite = {
  dailyUsdCaps: { "*": 5 },
  dailyTotalUsdCap: 25,
  dailyFreeTokenCaps: { ollama: 5_000_000, "*": 3_000_000 },
  warnAtFraction: 0.8,
};

/** Same file and defaults as the core usage ledger (usage-settings.json). A broken file falls back to the defaults. */
export function loadUsageSettingsLite(env: NodeJS.ProcessEnv = process.env): UsageSettingsLite {
  const file = env["SPARK_USAGE_SETTINGS_FILE"] || join(env["SPARK_DATA_BASE_DIR"] || homedir(), ".spark", "v2", "usage-settings.json");
  try {
    if (!existsSync(file)) return DEFAULT_SETTINGS;
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<UsageSettingsLite>;
    return {
      ...DEFAULT_SETTINGS,
      ...(typeof raw.dailyTotalUsdCap === "number" ? { dailyTotalUsdCap: raw.dailyTotalUsdCap } : {}),
      ...(typeof raw.warnAtFraction === "number" ? { warnAtFraction: raw.warnAtFraction } : {}),
      dailyUsdCaps: { ...DEFAULT_SETTINGS.dailyUsdCaps, ...(raw.dailyUsdCaps ?? {}) },
      dailyFreeTokenCaps: { ...DEFAULT_SETTINGS.dailyFreeTokenCaps, ...(raw.dailyFreeTokenCaps ?? {}) },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

interface LedgerLine {
  day: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
}

function parseLines(text: string): LedgerLine[] {
  const out: LedgerLine[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as Record<string, unknown>;
      if (typeof e["day"] !== "string" || typeof e["provider"] !== "string") continue;
      out.push({ day: e["day"], provider: e["provider"], inputTokens: num(e["inputTokens"]), outputTokens: num(e["outputTokens"]), costUsd: typeof e["costUsd"] === "number" ? e["costUsd"] : null });
    } catch {
      continue;
    }
  }
  return out;
}

/** Port of the core daily-limit check (same wording). Warnings only. A test keeps both in step. */
export function checkDailyCapsLite(settings: UsageSettingsLite, text: string, day: string): SparkUsageWarning[] {
  const today = parseLines(text).filter((e) => e.day === day);
  const warnings: SparkUsageWarning[] = [];
  const push = (used: number, cap: number, scope: string, unit: string) => {
    if (!(cap > 0)) return;
    const f = used / cap;
    if (f >= 1) warnings.push({ level: "over", scope, message: `${scope}: today's ${unit} use ${used.toFixed(unit === "USD" ? 2 : 0)} is over your daily limit ${cap}. Nothing was stopped.` });
    else if (f >= settings.warnAtFraction) warnings.push({ level: "warn", scope, message: `${scope}: today's ${unit} use ${used.toFixed(unit === "USD" ? 2 : 0)} is at ${Math.round(f * 100)}% of your daily limit ${cap}.` });
  };
  let paidTotal = 0;
  for (const p of [...new Set(today.map((e) => e.provider))]) {
    const rows = today.filter((e) => e.provider === p);
    const priced = rows.filter((e) => e.costUsd !== null);
    const isFree = priced.length > 0 && priced.every((e) => e.costUsd === 0);
    const tokens = rows.reduce((s, e) => s + e.inputTokens + e.outputTokens, 0);
    if (isFree || priced.length === 0) {
      push(tokens, settings.dailyFreeTokenCaps[p] ?? settings.dailyFreeTokenCaps["*"] ?? 0, p, "token");
    } else {
      const usd = priced.reduce((s, e) => s + (e.costUsd ?? 0), 0);
      paidTotal += usd;
      push(usd, settings.dailyUsdCaps[p] ?? settings.dailyUsdCaps["*"] ?? 0, p, "USD");
    }
  }
  push(paidTotal, settings.dailyTotalUsdCap, "all paid providers", "USD");
  return warnings;
}

export function readSparkUsageSummary(env: NodeJS.ProcessEnv = process.env): SparkUsageSummary {
  const ledgerPath = sparkUsageLedgerPath(env);
  if (!existsSync(ledgerPath)) return { ledgerPath, rows: [], empty: true, warnings: [] };
  try {
    const text = readFileSync(ledgerPath, "utf8");
    const rows = summarizeLedgerText(text);
    const warnings = checkDailyCapsLite(loadUsageSettingsLite(env), text, new Date().toISOString().slice(0, 10));
    return { ledgerPath, rows, empty: rows.length === 0, warnings };
  } catch {
    return { ledgerPath, rows: [], empty: true, warnings: [] };
  }
}
