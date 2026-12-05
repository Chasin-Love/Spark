import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { estimateCostUsd, lookupPrice, type ModelPrice } from "./pricing.js";

export type TokenSource = "provider" | "estimated";

export interface LedgerEntryInput {
  readonly provider: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedTokens?: number;
  /** Where the token counts came from. Estimated counts are marked, never passed off as exact. */
  readonly tokenSource: TokenSource;
  readonly at?: Date;
}

export interface LedgerEntry extends Required<Omit<LedgerEntryInput, "at">> {
  readonly id: number;
  readonly ts: string;
  readonly day: string;
  readonly costUsd: number;
  readonly priceUnknown: boolean;
}

export interface DayTotals {
  readonly day: string;
  readonly tokens: number;
  readonly costUsd: number;
}

/** Local calendar day (the user's own timezone), YYYY-MM-DD. */
export function localDay(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

/**
 * Local usage ledger: one row per model call, for EVERY provider including free and local ones.
 * Stored in a SQLite file readable only by the owner. Nothing here is ever sent anywhere.
 */
export class UsageLedger {
  private readonly db: DatabaseSync;

  constructor(
    path: string,
    private readonly prices?: Readonly<Record<string, ModelPrice>>,
  ) {
    if (path !== ":memory:") {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      if (!existsSync(path)) closeSync(openSync(path, "a", 0o600));
      try {
        chmodSync(path, 0o600);
      } catch {
        // Windows has no POSIX modes; the per-user profile folder is the protection there.
      }
    }
    this.db = new DatabaseSync(path);
    this.db.exec(`CREATE TABLE IF NOT EXISTS usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts TEXT NOT NULL, day TEXT NOT NULL,
      provider TEXT NOT NULL, model TEXT NOT NULL,
      input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cached_tokens INTEGER NOT NULL,
      token_source TEXT NOT NULL CHECK (token_source IN ('provider','estimated')),
      cost_usd REAL NOT NULL, price_unknown INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS usage_day_provider ON usage(day, provider);`);
  }

  record(input: LedgerEntryInput): LedgerEntry {
    const at = input.at ?? new Date();
    const cachedTokens = input.cachedTokens ?? 0;
    const found = this.prices
      ? lookupPrice(input.provider, input.model, this.prices)
      : lookupPrice(input.provider, input.model);
    const costUsd = estimateCostUsd(found.price, { ...input, cachedTokens });
    const row = {
      ts: at.toISOString(),
      day: localDay(at),
      provider: input.provider,
      model: input.model,
      inputTokens: input.inputTokens,
      outputTokens: input.outputTokens,
      cachedTokens,
      tokenSource: input.tokenSource,
      costUsd,
      priceUnknown: found.unknown,
    };
    const result = this.db
      .prepare(
        `INSERT INTO usage (ts, day, provider, model, input_tokens, output_tokens, cached_tokens, token_source, cost_usd, price_unknown)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(row.ts, row.day, row.provider, row.model, row.inputTokens, row.outputTokens,
        row.cachedTokens, row.tokenSource, row.costUsd, row.priceUnknown ? 1 : 0);
    return { id: Number(result.lastInsertRowid), ...row };
  }

  /** Totals for one provider on one local day. */
  providerDay(provider: string, day: string): DayTotals {
    const r = this.db
      .prepare(
        `SELECT COALESCE(SUM(input_tokens+output_tokens),0) AS t, COALESCE(SUM(cost_usd),0) AS c
         FROM usage WHERE day=? AND provider=?`,
      )
      .get(day, provider) as { t: number; c: number };
    return { day, tokens: Number(r.t), costUsd: Number(r.c) };
  }

  /** Totals across the given providers (used for the one total paid cap). */
  providersDay(providers: readonly string[], day: string): DayTotals {
    let tokens = 0;
    let costUsd = 0;
    for (const p of providers) {
      const t = this.providerDay(p, day);
      tokens += t.tokens;
      costUsd += t.costUsd;
    }
    return { day, tokens, costUsd };
  }

  knownProviders(day: string): string[] {
    return (this.db.prepare(`SELECT DISTINCT provider FROM usage WHERE day=?`).all(day) as { provider: string }[])
      .map((r) => r.provider);
  }

  /** Full export so the user can challenge a bill. CSV with a header row. */
  exportCsv(): string {
    const rows = this.db.prepare(`SELECT * FROM usage ORDER BY id`).all() as Record<string, unknown>[];
    const head = "id,ts,day,provider,model,input_tokens,output_tokens,cached_tokens,token_source,cost_usd,price_unknown";
    const cell = (v: unknown) => {
      const s = String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    return [head, ...rows.map((r) => [r.id, r.ts, r.day, r.provider, r.model, r.input_tokens, r.output_tokens,
      r.cached_tokens, r.token_source, r.cost_usd, r.price_unknown].map(cell).join(","))].join("\n") + "\n";
  }

  close(): void {
    this.db.close();
  }
}
