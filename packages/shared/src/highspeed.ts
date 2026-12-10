import { z } from "zod";
import {
  modelExecutionSelectionFallbackReasonSchema,
  type ModelExecutionSelectionFallback,
} from "./model-execution.js";
import type { ModelSelection } from "./model-selection.js";
import { BUILTIN_MODEL_PROVIDER_IDS } from "./model-provider-types.js";

/**
 * The business error code (HTTP 400 / provider_code=3402) the boost gateway returns when a card expires in the middle of a Turn.
 * See docs/highspeed/highspeed-card-spec.md: on a hit, keep the context and fall back to the original model to finish this turn.
 */
export const HIGHSPEED_CARD_EXPIRED_PROVIDER_ERROR_CODE = "3402";

/**
 * The hidden Built-in Provider of the boost card; the endpoint and model list are provided by the Spark Built-in Provider Config
 * (config/provider/zcode-builtin.json), and here only the ID referenced across layers is kept.
 * Split by account Family under the same rule as Off-Peak: the card is a draw on the current account's Coding Plan benefit,
 * and does not silently migrate across Families.
 */
export const HIGHSPEED_PROVIDER_IDS = {
  zai: "account:zai-highspeed-card",
  bigmodel: "account:bigmodel-highspeed-card",
} as const;

export function resolveHighspeedProviderId(
  family: "zai" | "bigmodel",
): (typeof HIGHSPEED_PROVIDER_IDS)[typeof family] {
  return HIGHSPEED_PROVIDER_IDS[family];
}

/**
 * Judge whether a Selection points to the boost card Provider. After splitting by Family it can no longer be compared with a single constant,
 * otherwise a BigModel account's card would be judged 'not boosted' at queue promotion and the card silently dropped.
 */
export function isHighspeedProviderId(providerId: string | undefined): boolean {
  if (providerId === undefined) return false;
  return Object.values(HIGHSPEED_PROVIDER_IDS).some((id) => id === providerId);
}

/**
 * The provider contract value of the draw body: the server highspeed allowlist recognizes only the builtin identity of Coding Plan
 * (builtin:zai-coding-plan / builtin:bigmodel-coding-plan, confirmed with the server on 2026-09-17;
 * the "zai" in the design doc example is an abbreviated illustration, not an online value). Start Plan, Off-Peak, API Key and
 * custom Providers are all not in the allowlist, and must be resolved to null and then degraded, and sending after mapping is forbidden.
 */
export const HIGHSPEED_DRAW_PROVIDER_IDS = {
  zai: "builtin:zai-coding-plan",
  bigmodel: "builtin:bigmodel-coding-plan",
} as const;

const HIGHSPEED_DRAW_PROVIDER_ID_BY_PROVIDER_ID = new Map<string, string>([
  [BUILTIN_MODEL_PROVIDER_IDS.zaiIndividualCodingPlan, HIGHSPEED_DRAW_PROVIDER_IDS.zai],
  [BUILTIN_MODEL_PROVIDER_IDS.zaiTeamCodingPlan, HIGHSPEED_DRAW_PROVIDER_IDS.zai],
  [BUILTIN_MODEL_PROVIDER_IDS.bigmodelIndividualCodingPlan, HIGHSPEED_DRAW_PROVIDER_IDS.bigmodel],
  [BUILTIN_MODEL_PROVIDER_IDS.bigmodelTeamCodingPlan, HIGHSPEED_DRAW_PROVIDER_IDS.bigmodel],
]);

/** Resolve the session-selected Provider ID into an allowlist provider value usable in the draw body; returns null on no match. */
export function resolveHighspeedDrawProviderId(providerId: string): string | null {
  return HIGHSPEED_DRAW_PROVIDER_ID_BY_PROVIDER_ID.get(providerId) ?? null;
}

export const highspeedCardSchema = z.object({
  card_id: z.string().min(1),
  task_id: z.string().min(1),
  provider: z.string().min(1),
  model: z.string().min(1),
  issued_at: z.number().int().nonnegative(),
  expires_at: z.number().int().nonnegative(),
});

/**
 * The protocol-level card snapshot written into message.data. The version field ensures later extensions can still read old messages tolerantly.
 */
export const highspeedMessageMetaSchema = z
  .object({
    schemaVersion: z.literal(1),
    cardId: z.string().min(1),
    ownerKey: z
      .string()
      .regex(/^v1:[a-f0-9]{64}$/)
      .optional(),
    taskId: z.string().min(1),
    provider: z.string().min(1),
    model: z.string().min(1),
    issuedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative(),
    /** The ordinary Pro/Max decode TPS sampled from the Coding Plan health check when this turn was sent. */
    regularTps: z.number().positive().optional(),
    /** Completion-state statistics; these fields are written atomically by the same CLI persistence update. */
    outputTokens: z.number().int().nonnegative().optional(),
    durationMs: z.number().nonnegative().optional(),
    /** The card-level average completion TPS sampled from Highspeed healthy usage after the card expired. */
    highspeedTps: z.number().positive().optional(),
    savedDurationMs: z.number().nonnegative().optional(),
    /** The real time breakdown the CLI aggregates from runtime events; when absent the client falls back to a 20/80 estimate. */
    modelDurationMs: z.number().nonnegative().optional(),
    toolDurationMs: z.number().nonnegative().optional(),
    otherDurationMs: z.number().nonnegative().optional(),
    /** The moment a boost request failed within a Turn and fell back to the ordinary model; used only to project the degradation prompt, and does not change share statistics. */
    fallbackAt: z.number().int().nonnegative().optional(),
    /** The fallback reason: card expired or another boost request failure; the Renderer picks the prompt copy by it, and old data defaults to card expired when absent. */
    fallbackReason: modelExecutionSelectionFallbackReasonSchema.optional(),
  })
  .strict();

export const highspeedDrawRequestSchema = z.object({
  task_id: z.string().min(1),
  provider: z.string().min(1),
  model: z.string().min(1),
});

export const highspeedDrawResponseSchema = z.object({
  code: z.number().int(),
  msg: z.string(),
  data: z.object({
    card: highspeedCardSchema.nullable(),
    next_draw_at: z.number().int().nonnegative(),
  }),
});

export const highspeedHealthyResponseSchema = z.object({
  code: z.number().int(),
  msg: z.string(),
  data: z.object({
    card_id: z.string().min(1),
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    duration_seconds: z.number().int().nonnegative(),
  }),
});

export type HighspeedCardApi = z.infer<typeof highspeedCardSchema>;
export type HighspeedMessageMeta = z.infer<typeof highspeedMessageMetaSchema>;
export type HighspeedDrawRequest = z.infer<typeof highspeedDrawRequestSchema>;
export type HighspeedDrawResponse = z.infer<typeof highspeedDrawResponseSchema>;
export type HighspeedHealthyResponse = z.infer<typeof highspeedHealthyResponseSchema>;

export interface HighspeedCardUsage {
  cardId: string;
  promptTokens: number;
  completionTokens: number;
  durationSeconds: number;
}

export interface HighspeedCardSnapshot {
  cardId: string;
  ownerKey?: string;
  taskId: string;
  provider: string;
  model: string;
  issuedAt: number;
  expiresAt: number;
  regularTps?: number;
}

export type HighspeedPrepareFallbackReason =
  | "automation"
  | "cooldown"
  | "draw-miss"
  | "draw-timeout"
  | "expired"
  | "foreign-card"
  | "no-coding-plan"
  | "unavailable";

export interface HighspeedPrepareTurnParams {
  taskId: string;
  /**
   * The Provider ID of the session model selection. The provider contract of the draw body is the Coding Plan
   * builtin identity in the allowlist (builtin:zai-coding-plan / builtin:bigmodel-coding-plan), resolved by the service layer
   * before sending; callers are forbidden to pass an allowlist value directly or pass the full providerId through to the link
   * (passing it through would be rejected by the server allowlist with a 3001 parameter error).
   */
  providerId: string;
  /**
   * The model currently selected by the session. Besides the provider allowlist, the model must also belong to the selected Coding Plan Provider's
   * model catalog (the Built-in Provider Config projection) to start a new draw; a stale (coding-plan provider,
   * offline model) combination is degraded as unavailable (spec section 3 rule 14).
   */
  model: string;
  /**
   * The reasoning level currently in effect for the session. Boost changes only the endpoint and not the model, and the card's modelSelection must carry the reasoningLevel
   * consistent with the session; otherwise the CLI Registry would judge, because the execution selection lacks a level,
   * reasoning-level-missing, and throw "Reasoning level is required", making the whole turn fail to send.
   * Omitted when the model has no reasoning levels (no options written).
   */
  reasoningLevel?: string;
  /** Indicates only that this turn was dispatched by Automation; the sticky cronAutomationId on the Task must not be used instead. */
  automationId?: string;
  waitBudgetMs?: number;
}

/**
 * The single-turn boost execution material. Static facts (endpoint, API shape, model capabilities) are provided by the Built-in Provider Config,
 * and here only 'which model this turn selects' and 'the dynamic authentication of this execution' are carried, and pushing down a provider definition again is forbidden.
 */
export interface HighspeedTurnExecution {
  modelSelection: ModelSelection;
  requestAuth: { apiKey: string; headers: Record<string, string> };
  /**
   * When a boost request fails in any way, fall back to the original model to finish this turn; card expiry (3402) and other failures give different reasons by rule.
   * The fallback target `target` is the submitted selection at draw time (the session's original model + level); the CLI prefers it, and only when absent falls back to the session's resident selection.
   */
  selectionFallback: ModelExecutionSelectionFallback;
}

export type HighspeedPrepareTurnResult =
  | {
      kind: "accelerated";
      card: HighspeedCardSnapshot;
      nextDrawAt: number;
      /** The Mock keeps only the boost business semantics; omitting this field is enough to keep using the session's ordinary reasoning route. */
      execution?: HighspeedTurnExecution;
    }
  | {
      kind: "fallback";
      reason: HighspeedPrepareFallbackReason;
      card?: HighspeedCardSnapshot;
      nextDrawAt: number | null;
    };

export interface HighspeedServiceSnapshot {
  card: HighspeedCardSnapshot | null;
  nextDrawAt: number | null;
  drawing: boolean;
}

export type HighspeedMockScenario =
  | "hit-fast"
  | "miss"
  | "hit-after-timeout"
  | "hit-invalid-model"
  | "hit-queue-edit"
  | "existing-foreign-task-card"
  | "expired-card";
