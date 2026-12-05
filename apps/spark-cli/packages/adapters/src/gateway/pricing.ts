// Local gateway pricing table. USD per 1M tokens. "asOf" says when the numbers were checked on the
// provider's own page; edit this table (or override it from settings) when prices change.
export interface ModelPrice {
  readonly inputPerM: number;
  readonly outputPerM: number;
  readonly cachedInputPerM?: number;
}

export const PRICES_AS_OF = "2026-12-01";

/** Keyed by "<provider>/<model-prefix>". The longest matching prefix wins. */
export const DEFAULT_PRICES: Readonly<Record<string, ModelPrice>> = {
  "anthropic/sonnet": { inputPerM: 2, outputPerM: 10, cachedInputPerM: 0.1 },
  "anthropic/opus": { inputPerM: 4, outputPerM: 20 },
  "anthropic/haiku": { inputPerM: 0.1, outputPerM: 0.5 },
  "openai/gpt-6.2-sol": { inputPerM: 2, outputPerM: 10 },
  "openai/gpt-6.2-astra": { inputPerM: 8, outputPerM: 40 },
  "openai/gpt-6-luna": { inputPerM: 0.1, outputPerM: 0.5 },
  // Kimi: re-checked 2026-12-01 on the provider's own pages (platform.kimi.ai/ and /docs/pricing/chat).
  "kimi/k3.1-pro-highspeed": { inputPerM: 4, outputPerM: 20, cachedInputPerM: 0.2 },
  "kimi/k3.1": { inputPerM: 2, outputPerM: 10, cachedInputPerM: 0.2 },
  "kimi/k3": { inputPerM: 3, outputPerM: 15, cachedInputPerM: 0.3 },
  // Free or local: priced at zero, but still counted and capped by tokens.
  "ollama/": { inputPerM: 0, outputPerM: 0 },
  "nvidia/": { inputPerM: 0, outputPerM: 0 },
};

export const FREE_PROVIDERS: ReadonlySet<string> = new Set(["ollama", "nvidia"]);

export interface PriceLookup {
  readonly price: ModelPrice;
  /** True when no table entry matched and the highest listed price was used. */
  readonly unknown: boolean;
}

export function lookupPrice(
  provider: string,
  model: string,
  table: Readonly<Record<string, ModelPrice>> = DEFAULT_PRICES,
): PriceLookup {
  const key = `${provider}/${model}`.toLowerCase();
  let best: string | undefined;
  for (const candidate of Object.keys(table)) {
    if (key.startsWith(candidate) && (best === undefined || candidate.length > best.length)) {
      best = candidate;
    }
  }
  if (best !== undefined) return { price: table[best]!, unknown: false };
  if (FREE_PROVIDERS.has(provider.toLowerCase())) {
    return { price: { inputPerM: 0, outputPerM: 0 }, unknown: false };
  }
  // Unknown paid price: bill at the highest listed price until the user sets one, and flag it.
  const all = Object.values(table);
  return {
    price: {
      inputPerM: Math.max(...all.map((p) => p.inputPerM)),
      outputPerM: Math.max(...all.map((p) => p.outputPerM)),
    },
    unknown: true,
  };
}

export function estimateCostUsd(
  price: ModelPrice,
  usage: { inputTokens: number; outputTokens: number; cachedTokens?: number },
): number {
  const cached = Math.min(usage.cachedTokens ?? 0, usage.inputTokens);
  const fresh = usage.inputTokens - cached;
  const cachedRate = price.cachedInputPerM ?? price.inputPerM;
  return (fresh * price.inputPerM + cached * cachedRate + usage.outputTokens * price.outputPerM) / 1e6;
}
