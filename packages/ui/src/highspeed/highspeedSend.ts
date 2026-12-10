import type {
  HighspeedCardSnapshot,
  HighspeedMessageMeta,
  HighspeedPrepareTurnResult,
  ModelSelection,
} from "@spark/shared";
import type { CommandPayloadMap } from "@spark/shared/forge-protocol-v4";

/** Same source as the protocol payload, so the Renderer does not maintain another copy of the execution material shape. */
type HighspeedModelExecution = NonNullable<CommandPayloadMap["sendText"]["modelExecution"]>;

export type HighspeedTurnPreparer = (
  taskId: string,
  submissionSelection?: ModelSelection,
) => Promise<HighspeedPrepareTurnResult | null>;

/** Fields in the session projection/draft that can take part in resolving the Highspeed prepare selection (structurally compatible with the snapshot config). */
export interface HighspeedPrepareSelectionSource {
  readonly provider?: string;
  readonly model?: string;
  readonly thought?: string;
  readonly modelSelection?: ModelSelection;
}

/**
 * Resolves the provider/model/reasoningLevel of Highspeed prepare (spec §3 rule 15):
 * same source as this submission's modelSelection: a model the user just switched to must drive admission on the first send,
 * and it is forbidden to draw a card with the old combination in the session projection and then overwrite the submitted selection with the card's model. When the submitted selection is missing,
 * fall back field by field from the session projection → draft → initial draft; returns null when provider or model cannot be resolved.
 */
export function resolveHighspeedPrepareSelection(input: {
  submissionSelection?: ModelSelection;
  projectedConfig?: HighspeedPrepareSelectionSource | null;
  draftConfig?: HighspeedPrepareSelectionSource | null;
  initialDraftConfig?: HighspeedPrepareSelectionSource | null;
}): { provider: string; model: string; reasoningLevel?: string } | null {
  const { submissionSelection } = input;
  const fallbacks = [input.projectedConfig, input.draftConfig, input.initialDraftConfig];
  const provider = submissionSelection?.providerId ?? fallbacks.find((c) => c?.provider)?.provider;
  const model = submissionSelection?.modelId ?? fallbacks.find((c) => c?.model)?.model;
  if (!provider || !model) return null;
  const reasoningLevel =
    submissionSelection?.options?.reasoningLevel ??
    fallbacks
      .map((c) => c?.thought || c?.modelSelection?.options?.reasoningLevel)
      .find((value) => !!value);
  return { provider, model, ...(reasoningLevel ? { reasoningLevel } : {}) };
}

export type HighspeedSendContext = {
  override: ReturnType<typeof buildHighspeedRuntimeOverride>;
  acceleratedCard?: HighspeedCardSnapshot;
};

/**
 * A Mock draw still keeps the accelerated metadata but has no Highspeed execution material,
 * so only the message metadata is written, and reasoning continues on the current session's normal provider/model.
 *
 * Accelerating this turn is expressed through the standard modelSelection + modelExecution{selectionScope:"execution"}:
 * static facts such as the endpoint come from the Built-in Provider Config, and the credentials belong only to this one execution and are not written into the session's persistent selection.
 * See docs/highspeed/highspeed-access-mode-migration.md.
 */
export function buildHighspeedRuntimeOverride(
  result: HighspeedPrepareTurnResult | null | undefined,
): {
  highspeedMeta?: HighspeedMessageMeta;
  modelSelection?: ModelSelection;
  modelExecution?: HighspeedModelExecution;
} {
  if (result?.kind !== "accelerated") return {};
  const highspeedMeta: HighspeedMessageMeta = {
    schemaVersion: 1,
    ...result.card,
  };
  if (!result.execution) return { highspeedMeta };
  return {
    highspeedMeta,
    modelSelection: result.execution.modelSelection,
    modelExecution: {
      selectionScope: "execution",
      requestAuth: result.execution.requestAuth,
      selectionFallback: result.execution.selectionFallback,
    },
  };
}

/**
 * Unifies the assembly of Highspeed results before sending, so each send path does not maintain its own payload and Renderer stats card.
 * The CLI is still the final admission authority; this only splits the result of the same prepare into two kinds of existing consumed data.
 */
export async function prepareHighspeedSendContext(
  taskId: string,
  prepareTurn: HighspeedTurnPreparer,
  submissionSelection?: ModelSelection,
): Promise<HighspeedSendContext> {
  const result = await prepareTurn(taskId, submissionSelection);
  return {
    override: buildHighspeedRuntimeOverride(result),
    ...(result?.kind === "accelerated" ? { acceleratedCard: result.card } : {}),
  };
}

/** Send wait budget: the card draw waits at most this long and then lets the normal send go (spec §1, §3). */
export const HIGHSPEED_SEND_WAIT_BUDGET_MS = 1000;
/**
 * Upper wait limit of the regular Decode TPS read on the send path. Enough to cover one RPC round trip on a Service cache hit
 * (including a websocket round trip on mobile Web), and deliberately not enough to wait for a real monitor network request.
 */
export const HIGHSPEED_REGULAR_TPS_WAIT_BUDGET_MS = 300;

/**
 * A decorative read on the send path (regularTps only decides the saved-time display, not authentication, selection or reasoning correctness):
 * waits at most min(300ms, what remains of the 1s send budget), and on timeout or failure always returns undefined so sendText submits immediately.
 * The request itself is not cancelled: the Service layer merges concurrent calls and caches for 5 minutes, so the one that timed out keeps completing and warms the cache, and the next turn hits it directly.
 *
 * Bug root cause: it previously awaited this read synchronously after prepareTurn drew a card, and its monitor-side 15s timeout
 * stretched the 1s send promise to up to 16s (spec §3 rule 12, §9.4).
 */
export async function readRegularTpsWithinSendBudget(params: {
  read: () => Promise<number | undefined>;
  /** Milliseconds this send has consumed from entering prepare until now, used to deduct from the remaining budget. */
  elapsedMs: number;
  onError?: (error: unknown) => void;
  onTimeout?: (budgetMs: number) => void;
  wait?: (milliseconds: number) => Promise<void>;
}): Promise<number | undefined> {
  const budgetMs = Math.max(
    0,
    Math.min(
      HIGHSPEED_REGULAR_TPS_WAIT_BUDGET_MS,
      HIGHSPEED_SEND_WAIT_BUDGET_MS - params.elapsedMs,
    ),
  );
  // Attach the catch first: whether or not a result is waited for, a failure when it completes in the background must not become an unhandled rejection.
  const reading = (async () => params.read())().then(
    (value) => ({ kind: "value" as const, value }),
    (error: unknown) => {
      params.onError?.(error);
      return { kind: "error" as const };
    },
  );
  if (budgetMs === 0) {
    params.onTimeout?.(0);
    return undefined;
  }
  const wait =
    params.wait ??
    ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const outcome = await Promise.race([
    reading,
    wait(budgetMs).then(() => ({ kind: "timeout" as const })),
  ]);
  if (outcome.kind === "timeout") {
    params.onTimeout?.(budgetMs);
    return undefined;
  }
  return outcome.kind === "value" ? outcome.value : undefined;
}
