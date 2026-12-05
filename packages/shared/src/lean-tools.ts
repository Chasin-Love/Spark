import { z } from "zod";
import { appToolSearchModeSchema, type AppToolSearchMode } from "./app-runtime-preferences.js";

/**
 * Lean tools for small local models. Tool search "local" loads most tool schemas on demand,
 * which cuts a bare first prompt from about 56k to about 35k characters (measured with the
 * real CLI, see ZCODE-LOGBOOK). The setting never blocks anything: "off" keeps the user's
 * own Tool search choice.
 */
export const leanToolsModeSchema = z.enum(["auto", "on", "plus", "off"]);
export type LeanToolsMode = z.infer<typeof leanToolsModeSchema>;
export const DEFAULT_LEAN_TOOLS_MODE: LeanToolsMode = "auto";

/** Context size at or below which a local model counts as small. */
export const LEAN_TOOLS_SMALL_CONTEXT_TOKENS = 32768;

/** Measured on a bare "hi" with the built CLI: chars of the request body. */
export const FIRST_PROMPT_CHARS_FULL_TOOLS = 56_483;
export const FIRST_PROMPT_CHARS_LEAN_TOOLS = 34_811;

/** Rough token estimate for JSON/English (3.5 chars per token, an estimate, not a tokenizer). */
export function estimateTokensFromChars(chars: number): number {
  return Math.round(chars / 3.5);
}

export function isLocalBaseUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1" || host.endsWith(".local")) return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  return url.port === "11434";
}

/**
 * This computer (loopback) or Ollama's usual port. What such a server really serves is set in the
 * server (Ollama starts at 4k to 16k), not by the window Spark's settings declare, so a big
 * declared window says nothing about what fits.
 */
export function isThisComputerOrOllamaUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return false;
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || /^127\./.test(host) || url.port === "11434";
}

export interface LeanToolsModelFacts {
  baseUrl?: string;
  /** Undefined when the model declares no context window. */
  contextWindow?: number;
}

/** True when the model looks like a small local one. Unknown context on a local URL counts as small. */
export function isSmallLocalModel(facts: LeanToolsModelFacts | undefined): boolean {
  if (!facts || !isLocalBaseUrl(facts.baseUrl)) return false;
  // On this computer / Ollama the declared window is not what is served (e.g. declared 1M, served 16k).
  if (isThisComputerOrOllamaUrl(facts.baseUrl)) return true;
  if (facts.contextWindow === undefined) return true;
  return facts.contextWindow <= LEAN_TOOLS_SMALL_CONTEXT_TOKENS;
}

export type LeanDecisionReason =
  | "lean-off"
  | "user-set-mode"
  | "forced-on"
  | "lean-plus-small-local-model"
  | "small-local-model"
  | "model-not-local-or-unknown";

/** Same decision as resolveEffectiveToolSearchMode, with the reason, so a log line can say why. */
export function explainEffectiveToolSearchMode(input: {
  toolSearchMode: AppToolSearchMode;
  leanTools: LeanToolsMode;
  model?: LeanToolsModelFacts;
}): { mode: AppToolSearchMode; reason: LeanDecisionReason } {
  if (input.leanTools === "off") return { mode: input.toolSearchMode, reason: "lean-off" };
  // Never override a mode the user already set to something other than the default "off".
  if (input.toolSearchMode !== "off") return { mode: input.toolSearchMode, reason: "user-set-mode" };
  if (input.leanTools === "on") return { mode: "local", reason: "forced-on" };
  // Lean+ is a stronger lean for small local models only; anything else keeps today's behavior.
  if (input.leanTools === "plus") {
    return isSmallLocalModel(input.model)
      ? { mode: "local-plus", reason: "lean-plus-small-local-model" }
      : { mode: input.toolSearchMode, reason: "model-not-local-or-unknown" };
  }
  return isSmallLocalModel(input.model)
    ? { mode: "local", reason: "small-local-model" }
    : { mode: input.toolSearchMode, reason: "model-not-local-or-unknown" };
}

/** The Tool search mode a new session starts with. */
export function resolveEffectiveToolSearchMode(input: {
  toolSearchMode: AppToolSearchMode;
  leanTools: LeanToolsMode;
  model?: LeanToolsModelFacts;
}): AppToolSearchMode {
  return explainEffectiveToolSearchMode(input).mode;
}

function findContextWindow(node: unknown, depth = 0): number | undefined {
  if (depth > 6 || node === null || typeof node !== "object") return undefined;
  const record = node as Record<string, unknown>;
  const direct = record.contextWindow;
  if (typeof direct === "number" && Number.isFinite(direct) && direct > 0) return direct;
  for (const value of Object.values(record)) {
    const found = findContextWindow(value, depth + 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Reads the default model's facts out of a parsed personal provider_config.json. Never throws. */
export function readDefaultModelFacts(parsed: unknown): LeanToolsModelFacts | undefined {
  try {
    const config = (parsed as { config?: Record<string, any> } | null)?.config;
    const selection = config?.defaultModelSelection;
    const providerRules: any[] = config?.providerConfigRules?.providerRules ?? [];
    const selected =
      selection && typeof selection.providerId === "string"
        ? providerRules.find((entry) => entry?.providerId === selection.providerId)
        : undefined;
    if (typeof selected?.config?.api?.baseUrl !== "string") {
      // No default model marked (the model was picked in the chat box), or the default is not in this
      // file: use a provider on this computer / Ollama if one exists, so small local models still go lean.
      // Never blocks: lean only loads tool schemas on demand.
      const local = providerRules.find((entry) => isThisComputerOrOllamaUrl(entry?.config?.api?.baseUrl));
      return local ? { baseUrl: local.config.api.baseUrl } : undefined;
    }
    const rule = selected;
    const baseUrl = rule?.config?.api?.baseUrl;
    const modelRules: any[] = [
      ...(config?.modelConfigRules?.providerModelRules ?? []),
      ...(config?.modelConfigRules?.manualProviderModelRules ?? []),
    ];
    const modelRule = modelRules.find(
      (entry) => entry?.providerId === selection.providerId && entry?.modelId === selection.modelId,
    );
    const contextWindow = modelRule ? findContextWindow(modelRule) : undefined;
    return {
      ...(typeof baseUrl === "string" ? { baseUrl } : {}),
      ...(contextWindow !== undefined ? { contextWindow } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Warn-only size hint shown in Settings. Numbers are estimates. */
export function describeFirstPromptSize(lean: boolean): {
  estimatedTokens: number;
  suggestedContext: number;
} {
  const estimatedTokens = estimateTokensFromChars(
    lean ? FIRST_PROMPT_CHARS_LEAN_TOOLS : FIRST_PROMPT_CHARS_FULL_TOOLS,
  );
  // Room for the answer and a few turns: round up to the next 8192 after adding 8k.
  const suggestedContext = Math.ceil((estimatedTokens + 8192) / 8192) * 8192;
  return { estimatedTokens, suggestedContext };
}

/** Tool search choices the Settings dropdown offers. "local-plus" is reached only through the Lean tools "Lean+" choice, never picked here. */
export const USER_SELECTABLE_TOOL_SEARCH_MODES: readonly AppToolSearchMode[] = appToolSearchModeSchema.options.filter(
  (mode) => mode !== "local-plus",
);
