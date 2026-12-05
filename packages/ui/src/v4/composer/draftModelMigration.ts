// Server-rule-driven draft model migration: pure judgment and client marker, spec in docs/chat/draft-model-migration.md.
// The judgment only reads the target Host's ModelSelectionView, and the marker lives in this device's localStorage, not in Session or Host state.
import { completeNewModelSelection } from "@spark/provider";
import {
  OFFICIAL_PROVIDER_TEMPLATE_IDS,
  type DraftModelMigrationNotice,
  type DraftModelMigrationRule,
} from "@spark/shared";
import type { ModelSelection } from "@spark/shared/model-selection";
import type { ModelSelectionView } from "@spark/services";
import { logger } from "@/logger.js";
import { composerScopeKey, type ComposerScope } from "@/v4/composer/composerDraftStore.js";

/** The single source chosen when a Root draft is opened once; only these two sources take part in migration. */
export type DraftModelMigrationSource = "rootDraft" | "recent";

export type DraftModelMigrationDecision =
  /** The condition is not yet met; no marker is written, and it is judged again on the next open. */
  | { readonly kind: "skip"; readonly reason: string }
  /** This rule version already has a conclusion for this source: write the marker but do not switch. */
  | { readonly kind: "settle"; readonly reason: string }
  | {
      readonly kind: "migrate";
      readonly from: ModelSelection;
      readonly selection: ModelSelection;
    };

const MARKER_KEY_PREFIX = "spark-draft-model-migration:v1:";
const NOTICE_KEY = "spark-draft-model-migration-notice:v1";

export function decideDraftModelMigration(input: {
  readonly rule: DraftModelMigrationRule;
  readonly marker: number | undefined;
  /** The original selection in the source at this open, i.e. the View's resolution input. */
  readonly base: ModelSelection;
  /** A ready View already resolved against base. */
  readonly view: ModelSelectionView;
}): DraftModelMigrationDecision {
  const { rule, base, view } = input;
  if ((input.marker ?? 0) >= rule.revision) return { kind: "skip", reason: "already-decided" };
  // An invalid selection keeps the existing behavior of "leave blank and wait for the user to re-select", and is not swapped for another model on the user's behalf.
  const effective = view.effectiveSelection;
  if (!effective || view.selectionIssue) return { kind: "skip", reason: "selection-unavailable" };
  // An account plan is remapped by the current connection, so the official source and target model must be judged by the effective Provider.
  const provider = view.providers.find(
    (candidate) => candidate.providerId === effective.providerId,
  );
  if (!provider) return { kind: "skip", reason: "provider-unavailable" };
  const official =
    provider.config.access?.type === "zhipu-account" ||
    (typeof provider.templateId === "string" &&
      OFFICIAL_PROVIDER_TEMPLATE_IDS.includes(provider.templateId));
  if (!official) return { kind: "settle", reason: "unofficial-provider" };
  if (effective.modelId === rule.targetModelId) return { kind: "settle", reason: "already-target" };
  if (rule.sourceModelIds && !rule.sourceModelIds.includes(effective.modelId))
    return { kind: "settle", reason: "not-source-model" };
  const target = provider.models.find((model) => model.modelId === rule.targetModelId);
  if (!target) return { kind: "skip", reason: "target-unavailable" };
  const reasoningLevel = effective.options?.reasoningLevel;
  const completed =
    reasoningLevel !== undefined &&
    target.config.optionSpecs.reasoningLevel.values.includes(reasoningLevel)
      ? { options: { reasoningLevel } }
      : completeNewModelSelection(view, {
          providerId: provider.providerId,
          modelId: rule.targetModelId,
        });
  if (!completed?.options) return { kind: "skip", reason: "target-unavailable" };
  return {
    kind: "migrate",
    from: effective,
    // Keep the original providerId: the connection remapping of an account plan stays the View's job, and the current connection is not hardcoded into the intent.
    selection: {
      providerId: base.providerId,
      modelId: rule.targetModelId,
      options: completed.options,
    },
  };
}

export function readDraftModelMigrationMarker(
  scope: ComposerScope,
  source: DraftModelMigrationSource,
): number | undefined {
  const value = readStorageJson(markerKey(scope));
  const revision = isRecord(value) ? value[source] : undefined;
  return typeof revision === "number" ? revision : undefined;
}

export function writeDraftModelMigrationMarker(
  scope: ComposerScope,
  source: DraftModelMigrationSource,
  revision: number,
): void {
  const key = markerKey(scope);
  const value = readStorageJson(key);
  const current = isRecord(value) ? value : {};
  const existing = current[source];
  // Only move forward, never back: the server rolling back to a lower revision cannot make an already-judged scope migrate again.
  if (typeof existing === "number" && existing >= revision) return;
  writeStorageJson(key, { ...current, [source]: revision });
}

/** The bubble is shown only once per device per rule version. */
export function shouldShowDraftModelMigrationNotice(revision: number): boolean {
  const value = readStorageJson(NOTICE_KEY);
  const shown = isRecord(value) ? value.revision : undefined;
  return typeof shown !== "number" || shown < revision;
}

/**
 * Pick the bubble copy by this device's UI language: exact language -> same language family -> English -> none (no bubble).
 * When several entries hit at the same level, first take the key identical to the language (such as zh), otherwise take the first in the server's delivery order.
 */
export function resolveDraftModelMigrationNoticeText(
  notice: DraftModelMigrationNotice,
  locale: string,
): string | null {
  const entries = Object.entries(notice).map(([key, text]) => [key.toLowerCase(), text] as const);
  const pick = (exact: string, language: string) =>
    entries.find(([key]) => key === exact)?.[1] ??
    entries.find(([key]) => key === language)?.[1] ??
    entries.find(([key]) => key.startsWith(`${language}-`))?.[1];
  const normalized = locale.toLowerCase();
  return pick(normalized, normalized.split("-")[0]!) ?? pick("en-us", "en") ?? null;
}

export function markDraftModelMigrationNoticeShown(revision: number): void {
  if (shouldShowDraftModelMigrationNotice(revision)) writeStorageJson(NOTICE_KEY, { revision });
}

function markerKey(scope: ComposerScope): string {
  return `${MARKER_KEY_PREFIX}${composerScopeKey(scope)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStorageJson(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as unknown) : null;
  } catch {
    // A damaged or unreadable marker is treated as not judged; the worst result is judging the same rule once more.
    return null;
  }
}

function writeStorageJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    logger.lifecycle.warn("[draft-model-migration] Failed to write the migration marker", { key, error });
  }
}
