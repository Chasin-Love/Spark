import { FREE_PROVIDERS } from "./pricing.js";
import type { UsageLedger } from "./ledger.js";

/** Default caps (daily, per provider, editable). */
export interface CapConfig {
  /** USD per local day for each paid provider. */
  readonly paidProviderUsd: Readonly<Record<string, number>>;
  /** Cap for any paid provider not listed above. */
  readonly otherPaidUsd: number;
  /** One total cap across all paid providers. */
  readonly totalPaidUsd: number;
  /** Tokens per local day for free providers. */
  readonly freeProviderTokens: Readonly<Record<string, number>>;
  readonly otherFreeTokens: number;
  /** Fraction at which a warning starts. */
  readonly warnAt: number;
  /** Ceiling reported with each decision. server.ts only uses it as the default max_tokens for an Anthropic-style request that sends none (no hidden smaller clamp); a request that sends its own max_tokens is passed on unchanged. */
  readonly maxOutputTokensPerRequest: number;
  /** "stop" refuses calls at 100 percent of a MONEY cap (paid providers); free providers only warn. "warn" only warns. */
  readonly enforcement: "stop" | "warn";
}

export const DEFAULT_CAPS: CapConfig = {
  paidProviderUsd: { anthropic: 15, openai: 10, kimi: 8 },
  otherPaidUsd: 5,
  totalPaidUsd: 25,
  freeProviderTokens: { nvidia: 3_000_000, ollama: 5_000_000 },
  otherFreeTokens: 3_000_000,
  warnAt: 0.8,
  maxOutputTokensPerRequest: 32_000,
  enforcement: "stop",
};

export type CapStatus = "ok" | "warn" | "stop";

export interface CapDecision {
  readonly status: CapStatus;
  /** False only when the status is "stop" and enforcement is "stop". */
  readonly allowed: boolean;
  readonly message?: string;
  /** Output token ceiling to apply to this request. */
  readonly maxOutputTokens: number;
}

function level(used: number, cap: number, warnAt: number): CapStatus {
  if (cap <= 0) return "stop";
  const f = used / cap;
  return f >= 1 ? "stop" : f >= warnAt ? "warn" : "ok";
}

const worst = (a: CapStatus, b: CapStatus): CapStatus =>
  a === "stop" || b === "stop" ? "stop" : a === "warn" || b === "warn" ? "warn" : "ok";

/** Checks a call BEFORE it goes out: the provider's own cap, and for paid providers the total cap. */
export function checkCaps(
  ledger: UsageLedger,
  provider: string,
  day: string,
  requestedMaxOutput: number | undefined,
  config: CapConfig = DEFAULT_CAPS,
): CapDecision {
  const maxOutputTokens = Math.min(requestedMaxOutput ?? config.maxOutputTokensPerRequest, config.maxOutputTokensPerRequest);
  const name = provider.toLowerCase();
  const today = ledger.providerDay(name, day);
  let status: CapStatus;
  const notes: string[] = [];
  if (FREE_PROVIDERS.has(name)) {
    const cap = config.freeProviderTokens[name] ?? config.otherFreeTokens;
    status = level(today.tokens, cap, config.warnAt);
    if (status !== "ok") notes.push(`${name} used ${today.tokens} of ${cap} tokens today`);
  } else {
    const cap = config.paidProviderUsd[name] ?? config.otherPaidUsd;
    status = level(today.costUsd, cap, config.warnAt);
    if (status !== "ok") notes.push(`${name} spent $${today.costUsd.toFixed(2)} of $${cap} today`);
    const paid = ledger.knownProviders(day).filter((p) => !FREE_PROVIDERS.has(p.toLowerCase()));
    if (!paid.includes(name)) paid.push(name);
    const total = ledger.providersDay(paid, day);
    const totalStatus = level(total.costUsd, config.totalPaidUsd, config.warnAt);
    if (totalStatus !== "ok") notes.push(`all paid providers spent $${total.costUsd.toFixed(2)} of $${config.totalPaidUsd} today`);
    status = worst(status, totalStatus);
  }
  // Money caps are a hard stop; free-provider token caps only warn.
  const allowed = !(status === "stop" && config.enforcement === "stop" && !FREE_PROVIDERS.has(name));
  const message =
    status === "ok"
      ? undefined
      : `${status === "stop" ? (allowed ? "Daily token budget passed (warning only, nothing is blocked)" : "Daily limit reached") : "Approaching daily limit"}: ${notes.join("; ")}. Limits reset at local midnight and can be edited.`;
  return { status, allowed, ...(message ? { message } : {}), maxOutputTokens };
}
