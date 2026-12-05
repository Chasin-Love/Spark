import { z } from "zod";
import { parsePluginStoreOrder, type PluginStoreOrder } from "./pluginStoreOrder.js";

/** Bubble copy: language tag -> plain text; contains only entries that passed validation, and the client has no default copy. */
export type DraftModelMigrationNotice = Readonly<Record<string, string>>;

/** The draft model migration rule pushed by operations; for semantics see docs/chat/draft-model-migration.md. */
export interface DraftModelMigrationRule {
  revision: number;
  targetModelId: string;
  sourceModelIds?: string[];
  /** When absent or with no valid entries no bubble is shown, and migration proceeds as usual. */
  notice?: DraftModelMigrationNotice;
}

/** Only explicitly onboarded public fields may enter the service snapshot, and no account or Provider configuration is passed through. */
export interface ClientConfigSnapshot {
  pluginStoreOrder: PluginStoreOrder | null;
  zsrcUrl: string | null;
  uiPluginRecommendations: { pluginId: string; surfaceId: string }[];
  draftModelMigration: DraftModelMigrationRule | null;
}

/** The refresh interval belongs to the reader's cache strategy, and does not enter the public snapshot. */
export interface ClientConfigResponse {
  snapshot: ClientConfigSnapshot;
  refreshIntervalMs: number;
}

const uiPluginRecommendationsSchema = z.array(
  z.object({
    pluginId: z.string().trim().min(1),
    surfaceId: z.string().trim().min(1),
  }),
);

const migrationModelIdSchema = z.string().trim().min(1);
// If any migration field is invalid the whole rule is void, to avoid a half rule switching the draft to an undeclared model; notice is validated separately entry by entry.
const draftModelMigrationSchema = z.object({
  revision: z.number().int().positive(),
  targetModelId: migrationModelIdSchema,
  sourceModelIds: z.array(migrationModelIdSchema).min(1).optional(),
});

const NOTICE_LOCALE_PATTERN = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const NOTICE_MAX_CHARACTERS = 256;
const NOTICE_LINE_BREAK_PATTERN = /[\r\n\u2028\u2029]/;

// The copy is only a prompt: an invalid entry drops only itself, and when the whole table is unusable it is treated as not configured, and must not make the migration rule invalid with it.
function parseDraftModelMigrationNotice(value: unknown): DraftModelMigrationNotice | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const entries = Object.entries(value).flatMap(([locale, text]) => {
    if (!NOTICE_LOCALE_PATTERN.test(locale) || typeof text !== "string") return [];
    const trimmed = text.trim();
    return trimmed &&
      Array.from(trimmed).length <= NOTICE_MAX_CHARACTERS &&
      !NOTICE_LINE_BREAK_PATTERN.test(trimmed)
      ? [[locale, trimmed] as const]
      : [];
  });
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function parseDraftModelMigration(value: unknown): DraftModelMigrationRule | null {
  const rule = draftModelMigrationSchema.safeParse(value).data;
  if (!rule) return null;
  const notice = parseDraftModelMigrationNotice((value as { notice?: unknown }).notice);
  return notice ? { ...rule, notice } : rule;
}

const zsrcSchema = z.object({
  url: z
    .string()
    .trim()
    .url()
    .refine((value) => /^https?:\/\//i.test(value)),
});

// Operations can tune the refresh to the minute level; the upper bound stays at the original one hour, and an absent or invalid value must not make the client more frequent or slower than before.
const REFRESH_INTERVAL_DEFAULT_SECONDS = 3600;
const REFRESH_INTERVAL_MIN_SECONDS = 60;
const REFRESH_INTERVAL_MAX_SECONDS = 3600;

/** Shared by the ClientConfigService and Built-in refresh; the input is the response's data.configs. */
export function resolveClientConfigRefreshIntervalMs(configs: unknown): number {
  const value =
    configs && typeof configs === "object" && !Array.isArray(configs)
      ? (configs as Record<string, unknown>).clientConfigRefreshIntervalSeconds
      : undefined;
  const seconds =
    typeof value === "number" && Number.isFinite(value) && value > 0
      ? Math.min(
          Math.max(Math.floor(value), REFRESH_INTERVAL_MIN_SECONDS),
          REFRESH_INTERVAL_MAX_SECONDS,
        )
      : REFRESH_INTERVAL_DEFAULT_SECONDS;
  return seconds * 1000;
}

export const clientConfigReadOptionsSchema = z.object({
  forceRefresh: z.boolean().optional(),
});
export type ClientConfigReadOptions = z.infer<typeof clientConfigReadOptionsSchema>;

const envelopeSchema = z.object({
  code: z.literal(0),
  data: z
    .object({
      configs: z
        .object({
          pluginStoreOrder: z.unknown().optional(),
          zsrc: z.unknown().optional(),
          uiPluginRecommendations: z.unknown().optional(),
          draftModelMigration: z.unknown().optional(),
          clientConfigRefreshIntervalSeconds: z.unknown().optional(),
        })
        .nullish(),
    })
    .nullish(),
});

export function parseClientConfigResponse(payload: unknown): ClientConfigResponse {
  const parsed = envelopeSchema.safeParse(payload);
  if (!parsed.success) throw new Error("Invalid public client config response");
  const configs = parsed.data.data?.configs;
  return {
    snapshot: {
      pluginStoreOrder: parsePluginStoreOrder(configs?.pluginStoreOrder),
      uiPluginRecommendations:
        uiPluginRecommendationsSchema.safeParse(configs?.uiPluginRecommendations).data ?? [],
      zsrcUrl: zsrcSchema.safeParse(configs?.zsrc).data?.url ?? null,
      draftModelMigration: parseDraftModelMigration(configs?.draftModelMigration),
    },
    refreshIntervalMs: resolveClientConfigRefreshIntervalMs(configs),
  };
}

export function parseClientConfigSnapshot(payload: unknown): ClientConfigSnapshot {
  return parseClientConfigResponse(payload).snapshot;
}
