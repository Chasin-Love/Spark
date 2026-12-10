import { isHighspeedProviderId } from "@spark/shared";
import { modelSelectionSchema, type ModelSelection } from "@spark/shared/model-selection";
import { submissionModeSchema, type SubmissionMode } from "@spark/shared/zcode-protocol-v4";
import type { ModelSelectionView } from "@spark/services";
import { logger } from "@/logger.js";
import { composerScopeKey, type ComposerScope } from "@/v4/composer/composerDraftStore.js";

// Keeps using the old key, and on read stays compatible with historical records that saved only a ModelSelection.
const COMPOSER_RECENT_KEY_PREFIX = "zcode-model-selection-recent-v1";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface ComposerRecent {
  readonly modelSelection?: ModelSelection;
  readonly mode?: SubmissionMode;
}

interface RecentScopeReceipt {
  scope: ComposerScope;
  order: number;
}

export interface FullAccessRecentReceipt extends RecentScopeReceipt {
  mode: "yolo" | "guarded";
}

export interface ComposerRecentReceipt extends RecentScopeReceipt {
  selection: { modelSelection: ModelSelection; mode: SubmissionMode };
}
let lastReceiptOrder = 0;
export function captureRecentOrder(): number {
  lastReceiptOrder = Math.max(Date.now() * 1000, lastReceiptOrder + 1);
  return lastReceiptOrder;
}

export function prepareComposerRecentReceipt(
  scope: ComposerScope,
  selection: ComposerRecentReceipt["selection"],
): ComposerRecentReceipt {
  return {
    scope: { ...scope },
    selection: JSON.parse(JSON.stringify(selection)),
    order: captureRecentOrder(),
  };
}
export function acceptComposerRecentReceipt(
  receipt: ComposerRecentReceipt | FullAccessRecentReceipt,
  storage: StorageLike | null = browserStorage(),
): boolean {
  if (!storage) return false;
  const submission = "selection" in receipt ? receipt.selection : undefined;
  const selection = modelSelectionSchema.safeParse(submission?.modelSelection);
  const mode = submissionModeSchema.safeParse("mode" in receipt ? receipt.mode : submission?.mode);
  if (
    !mode.success ||
    (submission && (!selection.success || isHighspeedProviderId(selection.data.providerId)))
  )
    return true;
  const key = resolveComposerRecentKey("", undefined, receipt.scope);
  try {
    let previous: { order?: number; modeOrder?: number } | null = null;
    try {
      previous = JSON.parse(storage.getItem(key) ?? "null");
    } catch {
      /* A damaged preference can be replaced by a real acceptance. */
    }
    // ACK/query/snapshot may arrive more than once; the persistence order keeps an old ACK after a refresh from rolling back the default config.
    if (typeof previous?.order === "number" && previous.order >= receipt.order) return true;
    // Authorization only advances the permission order. An earlier-submitted ACK may still fill in a model, but it cannot undo a newer authorization.
    const updateMode = receipt.order > (previous?.modeOrder ?? previous?.order ?? -1);
    if (!submission && !updateMode) return true;
    storage.setItem(
      key,
      JSON.stringify({
        ...previous,
        ...(submission && selection.success
          ? { modelSelection: selection.data, order: receipt.order }
          : {}),
        ...(updateMode ? { mode: mode.data, modeOrder: receipt.order } : {}),
      }),
    );
    return true;
  } catch (error) {
    logger.warn("[ComposerRecent] Failed to accept the config handoff, keeping the command recovery hint", error);
    return false;
  }
}

let submissionSequence = 0;
const acceptedSequences = new WeakMap<StorageLike, Map<string, number>>();

function resolveComposerRecentKey(
  workspacePath: string,
  workspaceIdentity?: string,
  scope?: ComposerScope,
): string {
  if (scope) return `spark-composer-recent:v2:${composerScopeKey(scope)}`;
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  return `${COMPOSER_RECENT_KEY_PREFIX}:${workspaceKey}`;
}

export function readComposerRecent(
  workspacePath: string,
  workspaceIdentity?: string,
  storage: StorageLike | null = browserStorage(),
  scope?: ComposerScope,
): ComposerRecent | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(resolveComposerRecentKey(workspacePath, workspaceIdentity, scope));
    if (!raw) return null;
    const record: unknown = JSON.parse(raw);
    if (!record || typeof record !== "object" || Array.isArray(record)) return null;
    // The two leaves are validated independently: an expired model or bad data must not take a valid permission down with it, and vice versa.
    const selection = modelSelectionSchema.safeParse(
      "modelSelection" in record ? record.modelSelection : record,
    );
    const mode = submissionModeSchema.safeParse("mode" in record ? record.mode : undefined);
    // Self-healing (spec §5.1): an existing Recent may have been overwritten by an acceleration round with a hidden acceleration Provider, and in the model view it
    // resolves to provider-not-found, which would stick the new-task draft's model selector in the empty state. Drop the model by leaf, keep the
    // mode, and the new draft falls back to the default selection; same criterion as readSessionModelSelection dropping an acceleration resident entry.
    const healedSelection =
      selection.success && !isHighspeedProviderId(selection.data.providerId)
        ? selection.data
        : undefined;
    // Spark: a remembered "yolo" (full access, no asking) is never carried into a new draft.
    // The user must choose it again each time. Other modes are still remembered.
    const keptMode = mode.success && mode.data !== "yolo" ? mode.data : undefined;
    if (!healedSelection && !keptMode) return null;
    return {
      ...(healedSelection ? { modelSelection: healedSelection } : {}),
      ...(keptMode ? { mode: keptMode } : {}),
    };
  } catch {
    return null;
  }
}

/** Captured when a real Submission is started; the returned function is called only after the accepted ACK. */
export function captureComposerRecentSubmission(
  workspacePath: string,
  submission: { readonly modelSelection: ModelSelection; readonly mode: SubmissionMode },
  workspaceIdentity?: string,
  storage: StorageLike | null = browserStorage(),
  scope?: ComposerScope,
): () => void {
  if (!storage) return () => {};
  const key = resolveComposerRecentKey(workspacePath, workspaceIdentity, scope);
  const mode = submissionModeSchema.safeParse(submission.mode);
  const modelSelection = normalizeSparseModelSelection(submission.modelSelection);
  if (modelSelection && isHighspeedProviderId(modelSelection.providerId)) {
    // Fallback (spec §5.1): an acceleration Provider is a single-round execution identity present in no model catalog, and writing it into Recent would make
    // a new-task draft seed resolve to empty. On the normal path SessionPane passes the Composer's original selection into the acceleration round; here
    // only the path that calls directly with the overwritten payload is intercepted; a skip does not advance the sequence and keeps the last valid record.
    logger.warn("[ComposerRecent] The submission points to an accelerator card Provider, skipping the preference record", {
      workspacePath,
      workspaceIdentity,
    });
    return () => {};
  }
  if (!mode.success || !modelSelection) {
    // Recent is an after-the-send incidental preference; on an input error only the recording is abandoned, and the authoritative command is never blocked.
    logger.warn("[ComposerRecent] The recent submission config format is invalid, skipping the preference record", {
      workspacePath,
      workspaceIdentity,
    });
    return () => {};
  }
  const sequence = ++submissionSequence;
  const recent = {
    modelSelection,
    mode: mode.data,
  };
  let accepted = acceptedSequences.get(storage);
  if (!accepted) {
    accepted = new Map();
    acceptedSequences.set(storage, accepted);
  }
  return () => {
    // Saving only the model would lose the permission when the first send migrates to Root; the two fields must be saved together.
    // Within one Renderer, take the most recent accepted submission by start order, so a late ACK from across Panes cannot write back an old preference.
    // An unaccepted candidate advances no watermark and changes neither the draft nor the CLI's input queue.
    if (sequence <= (accepted.get(key) ?? 0)) return;
    accepted.set(key, sequence);
    try {
      storage.setItem(key, JSON.stringify(recent));
    } catch (error) {
      // The authoritative send has already accepted it; a failed local preference write must not be reported as a send failure.
      logger.warn("[ComposerRecent] Failed to save the recent submission config", {
        workspacePath,
        workspaceIdentity,
        error,
      });
    }
  };
}

export function resolveDraftInitialModelSelection(
  view: ModelSelectionView | null,
  recent: ModelSelection | null,
): { readonly selection: ModelSelection | null; readonly invalidated: boolean } {
  // While the Registry has not arrived, an existing draft intent must not be misjudged as invalid; keep it as is until the same Hook
  // receives the View, then do the semantic validation.
  if (!view) return { selection: recent, invalidated: false };
  if (recent) {
    const model = findModel(view, recent);
    if (!model) return { selection: null, invalidated: true };
    const reasoning = recent.options?.reasoningLevel;
    if (
      reasoning === undefined ||
      !model.config.optionSpecs.reasoningLevel.values.includes(reasoning)
    ) {
      // Keep the Provider/Model identity but clear the invalid tier; the Composer pops no generic notification,
      // letting the empty Reasoning control directly ask the user for a new explicit choice.
      return {
        selection: { providerId: recent.providerId, modelId: recent.modelId },
        invalidated: true,
      };
    }
    return { selection: recent, invalidated: false };
  }
  return {
    selection:
      view.preferredSelection && isSelectionInView(view, view.preferredSelection)
        ? view.preferredSelection
        : null,
    invalidated: recent !== null,
  };
}

export function isSelectionInView(view: ModelSelectionView, selection: ModelSelection): boolean {
  const model = findModel(view, selection);
  if (!model) return false;
  const reasoning = selection.options?.reasoningLevel;
  const reasoningSpec = model.config.optionSpecs.reasoningLevel;
  return reasoning !== undefined && reasoningSpec.values.includes(reasoning);
}

/** Selection identity looks only at Provider, model and tier; object key order or extra fields do not affect the comparison. */
export function isSameModelSelection(
  left: ModelSelection | null | undefined,
  right: ModelSelection | null | undefined,
): boolean {
  return (
    left?.providerId === right?.providerId &&
    left?.modelId === right?.modelId &&
    left?.options?.reasoningLevel === right?.options?.reasoningLevel
  );
}

/**
 * The single entry through which a server-side draft-model migration rewrites Recent (docs/chat/draft-model-migration.md).
 * The write happens only while the stored value still equals the selection at judgment time, preserving mode, order and modeOrder; if a real send ACK
 * overwrites it in between, the rewrite is abandoned: the real send wins.
 */
export function replaceComposerRecentModelSelection(
  scope: ComposerScope,
  expected: ModelSelection,
  next: ModelSelection,
  storage: StorageLike | null = browserStorage(),
): boolean {
  if (!storage) return false;
  const key = resolveComposerRecentKey("", undefined, scope);
  try {
    const raw = storage.getItem(key);
    const record: unknown = raw ? JSON.parse(raw) : null;
    if (!record || typeof record !== "object" || Array.isArray(record)) return false;
    const wrapped = "modelSelection" in record;
    const current = modelSelectionSchema.safeParse(wrapped ? record.modelSelection : record);
    if (!current.success || !isSameModelSelection(current.data, expected)) return false;
    storage.setItem(
      key,
      JSON.stringify(wrapped ? { ...record, modelSelection: next } : { modelSelection: next }),
    );
    return true;
  } catch (error) {
    logger.lifecycle.warn("[ComposerRecent] Failed to rewrite Recent in the draft model migration", error);
    return false;
  }
}

function findModel(view: ModelSelectionView, selection: ModelSelection) {
  return view.providers
    .find((provider) => provider.providerId === selection.providerId)
    ?.models.find((candidate) => candidate.modelId === selection.modelId);
}

function normalizeSparseModelSelection(selection: ModelSelection): ModelSelection | null {
  const candidate =
    selection && typeof selection === "object" && !Array.isArray(selection) ? selection : null;
  const options = candidate?.options;
  const normalizedOptions =
    options?.reasoningLevel !== undefined ? { reasoningLevel: options.reasoningLevel } : {};
  const parsed = modelSelectionSchema.safeParse({
    providerId: candidate?.providerId,
    modelId: candidate?.modelId,
    ...(Object.keys(normalizedOptions).length > 0 ? { options: normalizedOptions } : {}),
  });
  return parsed.success ? parsed.data : null;
}

function browserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
