// The toolbar shows only the Composer's next-submission selection; Session is not a source for backfilling the live editor.
import type { SparkConfigOption } from "@spark/shared";
import type { ModelSelectionView } from "@spark/services";
import type { SessionConfigState } from "@spark/shared/zcode-protocol-v4";
import { resolveModelThoughtOption } from "@/lib/modelThoughtOption.js";
/** Project only the structured selection to the existing display controls; an old Snapshot or flat aliases must not be used to fill an empty selection. */
export function resolveDraftDisplayedConfig(
  composer: Partial<SessionConfigState>,
): SessionConfigState | null {
  const selection = composer.modelSelection;
  if (!selection) return null;
  return {
    modelSelection: selection,
    provider: selection.providerId,
    model: selection.modelId,
    thought: selection.options?.reasoningLevel ?? "",
    thoughtLevels: [],
    followupMode: composer.followupMode ?? "queue",
    mode: composer.mode ?? "build",
  };
}

export function resolveDraftModelThoughtOption(
  providerId: string,
  modelId: string,
  modelSelectionView: ModelSelectionView | null,
): SparkConfigOption | null {
  if (!modelSelectionView) return null;
  return resolveModelThoughtOption({
    modelSelectionView,
    providerId,
    modelId,
  });
}

export function resolveDraftThoughtCurrentValue(params: {
  thought: string | null | undefined;
  thoughtLevels: readonly string[];
}): string {
  const explicitThought = params.thought?.trim() ?? "";
  if (explicitThought && params.thoughtLevels.includes(explicitThought)) {
    return explicitThought;
  }

  // The display layer used to fill empty values with the catalog default / first item, making an unbound old session look as if its tier was already selected.
  // The current value recognizes only the selection result; completion for new creation / active model selection is owned by the Selection entry, and a restored empty value must be kept.
  return "";
}
