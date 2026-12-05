// Spark item 4: a local ledger of every model call (tokens, estimated cost), kept on this machine only.
// Every model is counted, free and local ones too. Daily limits only WARN (his rule: warn, never block).
// Prices live in a settings file with an "as of" date, so they change without code.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface LedgerEntry {
  ts: string;
  day: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  /** "provider" when the reply carried token counts, "estimated" when it did not. */
  tokenSource: "provider" | "estimated";
  /** Estimated cost in USD, or null when no price is known for this model. */
  costUsd: number | null;
  priceUnknown: boolean;
  /**
   * v116 item 36: for free / local models only. What these tokens WOULD cost at the official API price
   * (awareness only: the user paid nothing, and this number is never used by a limit). null = no known official price, tokens only.
   */
  estimatedUsd?: number | null;
  /** Short note on which official price was used (model, source, date), for the "estimated" label. */
  estimateBasis?: string;
}

/** An official API price used only to ESTIMATE what a free / local model would cost. Never used for limits. */
export interface OfficialPriceEntry {
  inputPerM: number;
  outputPerM: number;
  cachedPerM?: number;
  /** Date the price was read on the official page. */
  asOf: string;
  /** Official page the numbers came from. */
  source: string;
  /** Which official model the numbers belong to, when it is not exactly the model that ran. */
  basis: string;
}

export const DEFAULT_OFFICIAL_PRICES: Record<string, OfficialPriceEntry> = {
  // Key = start of the model name (lower case). Edit or add entries in usage-settings.json under "officialPrices".
  // Read on the official page 2026-12-05: qwen3.5-flash, International, 0 to 1M input tokens: $0.1 input, $0.4 output per 1M tokens.
  // No official API price exists for the small local sizes (for example 2b), so this is the nearest official model and is only an approximation.
  "qwen3.5": {
    inputPerM: 0.1,
    outputPerM: 0.4,
    asOf: "2026-12-05",
    source: "https://www.alibabacloud.com/help/en/model-studio/model-pricing",
    basis: "nearest official model qwen3.5-flash (International), approximate: no official API price for this local size",
  },
};

export interface PriceEntry {
  inputPerM: number;
  outputPerM: number;
  cachedPerM?: number;
}

export interface UsageSettings {
  asOf?: string;
  prices: Record<string, PriceEntry>;
  /** v116 item 36: official API prices used only to ESTIMATE the cost of free / local models. Editable. */
  officialPrices: Record<string, OfficialPriceEntry>;
  /** Daily USD cap per provider; key "*" is the default for other paid providers. */
  dailyUsdCaps: Record<string, number>;
  /** Daily total USD cap across paid providers. */
  dailyTotalUsdCap: number;
  /** Daily token caps for free (price 0) providers; key "*" is the default. */
  dailyFreeTokenCaps: Record<string, number>;
  warnAtFraction: number;
}

export const DEFAULT_USAGE_SETTINGS: UsageSettings = {
  prices: {},
  officialPrices: DEFAULT_OFFICIAL_PRICES,
  dailyUsdCaps: { "*": 5 },
  dailyTotalUsdCap: 25,
  dailyFreeTokenCaps: { ollama: 5_000_000, "*": 3_000_000 },
  warnAtFraction: 0.8,
};

export function defaultUsageDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(env["SPARK_DATA_BASE_DIR"] || homedir(), ".spark", "v2");
}

export function loadUsageSettings(env: NodeJS.ProcessEnv = process.env): UsageSettings {
  const file = env["SPARK_USAGE_SETTINGS_FILE"] || join(defaultUsageDir(env), "usage-settings.json");
  try {
    if (!existsSync(file)) return DEFAULT_USAGE_SETTINGS;
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<UsageSettings>;
    return {
      ...DEFAULT_USAGE_SETTINGS,
      ...raw,
      prices: { ...(raw.prices ?? {}) },
      officialPrices: { ...DEFAULT_OFFICIAL_PRICES, ...(raw.officialPrices ?? {}) },
      dailyUsdCaps: { ...DEFAULT_USAGE_SETTINGS.dailyUsdCaps, ...(raw.dailyUsdCaps ?? {}) },
      dailyFreeTokenCaps: { ...DEFAULT_USAGE_SETTINGS.dailyFreeTokenCaps, ...(raw.dailyFreeTokenCaps ?? {}) },
    };
  } catch {
    return DEFAULT_USAGE_SETTINGS;
  }
}

export function estimateCostUsd(
  settings: UsageSettings,
  provider: string,
  model: string,
  tokens: { input: number; output: number; cached: number },
): number | null {
  const price = settings.prices[`${provider}/${model}`] ?? settings.prices[provider];
  if (!price) return null;
  const cachedRate = price.cachedPerM ?? price.inputPerM;
  const freshInput = Math.max(0, tokens.input - tokens.cached);
  return (
    (freshInput * price.inputPerM + tokens.cached * cachedRate + tokens.output * price.outputPerM) / 1_000_000
  );
}

/** Providers that run on the user's own machine or on a free tier. Only these get an estimated cost. */
export const FREE_LOCAL_PROVIDERS: ReadonlySet<string> = new Set(["ollama", "nvidia", "lmstudio", "llamacpp", "llama.cpp", "vllm", "local"]);

/**
 * v116 item 36: official-price estimate for a free / local model. Longest matching model-name start wins.
 * Returns null when no official price is known: the screen then shows tokens only.
 */
export function estimateAtOfficialPrice(
  settings: UsageSettings,
  provider: string,
  model: string,
  tokens: { input: number; output: number; cached: number },
): { usd: number; basis: string } | null {
  const table = settings.officialPrices ?? DEFAULT_OFFICIAL_PRICES;
  const name = model.toLowerCase().replace(/^(ollama|nvidia)\//u, "");
  const full = `${provider}/${model}`.toLowerCase();
  let best: string | undefined;
  for (const key of Object.keys(table)) {
    const k = key.toLowerCase();
    if ((name.startsWith(k) || full.startsWith(k)) && (best === undefined || k.length > best.length)) best = key;
  }
  if (best === undefined) return null;
  const price = table[best]!;
  if (!(Number.isFinite(price.inputPerM) && Number.isFinite(price.outputPerM))) return null;
  const cachedRate = price.cachedPerM ?? price.inputPerM;
  const freshInput = Math.max(0, tokens.input - tokens.cached);
  const usd = (freshInput * price.inputPerM + tokens.cached * cachedRate + tokens.output * price.outputPerM) / 1_000_000;
  return { usd, basis: `${price.basis}; read ${price.asOf} at ${price.source}` };
}

/** Local calendar day (the user's own timezone), YYYY-MM-DD. Caps reset at local midnight, so entries are bucketed by local day. */
function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function buildLedgerEntry(
  settings: UsageSettings,
  call: {
    provider: string;
    model: string;
    inputTokens?: number;
    outputTokens?: number;
    cachedTokens?: number;
    now?: Date;
  },
): LedgerEntry {
  const reported = call.inputTokens !== undefined || call.outputTokens !== undefined;
  const input = Math.max(0, Math.round(call.inputTokens ?? 0));
  const output = Math.max(0, Math.round(call.outputTokens ?? 0));
  const cached = Math.max(0, Math.round(call.cachedTokens ?? 0));
  const cost = estimateCostUsd(settings, call.provider, call.model, { input, output, cached });
  const now = call.now ?? new Date();
  // Free / local = a local or free-tier provider with no real price (or a real price of 0). A provider with a real price,
  // or an unpriced paid provider, never gets an "estimated, you paid 0" label.
  const free = cost === 0 || (cost === null && FREE_LOCAL_PROVIDERS.has(call.provider.toLowerCase()));
  const estimate = free ? estimateAtOfficialPrice(settings, call.provider, call.model, { input, output, cached }) : null;
  return {
    ts: now.toISOString(),
    day: localDay(now),
    provider: call.provider,
    model: call.model,
    inputTokens: input,
    outputTokens: output,
    cachedTokens: cached,
    tokenSource: reported ? "provider" : "estimated",
    costUsd: cost,
    priceUnknown: cost === null,
    ...(free ? { estimatedUsd: estimate ? estimate.usd : null, ...(estimate ? { estimateBasis: estimate.basis } : {}) } : {}),
  };
}

export function readLedger(file: string): LedgerEntry[] {
  try {
    return readFileSync(file, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as LedgerEntry);
  } catch {
    return [];
  }
}

export interface CapWarning {
  level: "warn" | "over";
  scope: string;
  message: string;
}

/** Warnings only. Nothing here stops a call. */
export function checkDailyCaps(settings: UsageSettings, entries: readonly LedgerEntry[], day: string): CapWarning[] {
  const today = entries.filter((e) => e.day === day);
  const warnings: CapWarning[] = [];
  const push = (used: number, cap: number, scope: string, unit: string) => {
    if (!(cap > 0)) return;
    const f = used / cap;
    if (f >= 1) warnings.push({ level: "over", scope, message: `${scope}: today's ${unit} use ${used.toFixed(unit === "USD" ? 2 : 0)} is over your daily limit ${cap}. Nothing was stopped.` });
    else if (f >= settings.warnAtFraction) warnings.push({ level: "warn", scope, message: `${scope}: today's ${unit} use ${used.toFixed(unit === "USD" ? 2 : 0)} is at ${Math.round(f * 100)}% of your daily limit ${cap}.` });
  };
  const providers = [...new Set(today.map((e) => e.provider))];
  let paidTotal = 0;
  for (const p of providers) {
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

/**
 * His ruling (relayed 12-01 12:47): money caps are a hard stop at 100 percent. Free and local providers never block.
 * Checked BEFORE a call. "Paid" means the provider has a priced, non-zero cost today. Unpriced or zero-cost providers never block.
 */
export function checkMoneyCapBeforeCall(
  settings: UsageSettings,
  entries: readonly LedgerEntry[],
  day: string,
  provider: string,
): { blocked: boolean; message?: string } {
  const today = entries.filter((e) => e.day === day);
  const usdOf = (p: string) => today.filter((e) => e.provider === p).reduce((s, e) => s + (e.costUsd ?? 0), 0);
  const isPaid = (p: string) => usdOf(p) > 0;
  if (!isPaid(provider)) return { blocked: false };
  const cap = settings.dailyUsdCaps[provider] ?? settings.dailyUsdCaps["*"] ?? 0;
  const used = usdOf(provider);
  if (cap > 0 && used >= cap)
    return { blocked: true, message: `Daily money limit reached for ${provider}: $${used.toFixed(2)} of $${cap} today. Limits reset at local midnight and can be edited in usage-settings.json.` };
  const paidTotal = [...new Set(today.map((e) => e.provider))].filter(isPaid).reduce((s, p) => s + usdOf(p), 0);
  if (settings.dailyTotalUsdCap > 0 && paidTotal >= settings.dailyTotalUsdCap)
    return { blocked: true, message: `Daily money limit reached across paid providers: $${paidTotal.toFixed(2)} of $${settings.dailyTotalUsdCap} today. Limits reset at local midnight and can be edited in usage-settings.json.` };
  return { blocked: false };
}

/** Reads today's ledger and applies the money hard stop. Never throws; on any read problem it allows the call. */
export function moneyCapBlockForProvider(provider: string, env: NodeJS.ProcessEnv = process.env, now: Date = new Date()): string | undefined {
  try {
    if (env["VITEST"]) return undefined;
    const file = join(defaultUsageDir(env), "usage-ledger.jsonl");
    if (!existsSync(file)) return undefined;
    const d = now;
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const r = checkMoneyCapBeforeCall(loadUsageSettings(env), readLedger(file), day, provider);
    return r.blocked ? r.message : undefined;
  } catch {
    return undefined;
  }
}

/** Append one entry (owner-only file). Never throws. Returns the warnings for today. */
export function recordLedgerEntry(
  entry: LedgerEntry,
  options: { file?: string; settings?: UsageSettings; env?: NodeJS.ProcessEnv } = {},
): CapWarning[] {
  try {
    const env = options.env ?? process.env;
    const file = options.file ?? join(defaultUsageDir(env), "usage-ledger.jsonl");
    mkdirSync(dirname(file), { recursive: true });
    const fresh = !existsSync(file);
    appendFileSync(file, JSON.stringify(entry) + "\n", { mode: 0o600 });
    if (fresh) {
      try {
        chmodSync(file, 0o600);
      } catch {
        // Windows: mode bits are ignored
      }
    }
    return checkDailyCaps(options.settings ?? loadUsageSettings(env), readLedger(file), entry.day);
  } catch {
    return [];
  }
}

export interface LedgerSummaryRow {
  day: string;
  provider: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  /** Sum of known costs only; null when every call of the row had no known price. */
  costUsd: number | null;
  unpricedCalls: number;
  /** v116 item 36: "estimated at official price" total for free / local calls; null when none had a known official price. */
  estimatedUsd?: number | null;
  estimateBasis?: string;
}

/** Group ledger entries by day, provider and model. Every provider is treated the same way. */
export function summarizeLedger(entries: readonly LedgerEntry[]): LedgerSummaryRow[] {
  const rows = new Map<string, LedgerSummaryRow>();
  for (const e of entries) {
    const key = `${e.day}\u0000${e.provider}\u0000${e.model}`;
    const row =
      rows.get(key) ??
      ({ day: e.day, provider: e.provider, model: e.model, calls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, costUsd: null, unpricedCalls: 0 } as LedgerSummaryRow);
    row.calls += 1;
    row.inputTokens += e.inputTokens;
    row.outputTokens += e.outputTokens;
    row.cachedTokens += e.cachedTokens;
    if (e.costUsd === null) row.unpricedCalls += 1;
    else row.costUsd = (row.costUsd ?? 0) + e.costUsd;
    if (typeof e.estimatedUsd === "number") {
      row.estimatedUsd = (row.estimatedUsd ?? 0) + e.estimatedUsd;
      if (e.estimateBasis) row.estimateBasis = e.estimateBasis;
    }
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => a.day.localeCompare(b.day) || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));
}

function csvCell(value: string | number | null): string {
  if (value === null) return "";
  const text = String(value);
  // Neutralise spreadsheet formulas in names that come from config.
  const safe = /^[=+\-@\t\r]/u.test(text) && typeof value === "string" ? `'${text}` : text;
  return /[",\n\r]/u.test(safe) ? `"${safe.replace(/"/gu, '""')}"` : safe;
}

/** CSV for the user's own export. Cost is blank (not 0) when no price is known. */
export function ledgerSummaryToCsv(rows: readonly LedgerSummaryRow[]): string {
  const head = ["day", "provider", "model", "calls", "input_tokens", "output_tokens", "cached_tokens", "cost_usd", "unpriced_calls"];
  const lines = rows.map((r) =>
    [r.day, r.provider, r.model, r.calls, r.inputTokens, r.outputTokens, r.cachedTokens, r.costUsd === null ? null : Number(r.costUsd.toFixed(6)), r.unpricedCalls]
      .map(csvCell)
      .join(","),
  );
  return [head.join(","), ...lines].join("\n") + "\n";
}
