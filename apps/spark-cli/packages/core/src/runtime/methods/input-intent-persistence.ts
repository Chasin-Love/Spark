import type { SessionStorePort, SessionId } from "@spark/contracts";
import type { TurnInputIntentMetadata } from "../deps.js";

/**
 * Assemble the protocol-agnostic params of the runtime into the complete input facts shared by transcript/ledger.
 *
 * If only text and a group of metadata were saved separately, the recovery side would have to infer delivery,
 * steer and dispatch again, easily making the live projection and the cold snapshot show different states. Here it is
 * solidified once at the admission/drain boundary, and later consumers can only read, not guess again.
 */
export function buildPersistedConversationInputIntent(
  text: string,
  intent: TurnInputIntentMetadata | undefined,
  dispatchState: "queued" | "drained",
): Record<string, unknown> | undefined {
  if (!intent) return undefined;

  const steer = intent.fallbackReasonCode
    ? { state: "fellBack", reasonCode: intent.fallbackReasonCode }
    : intent.admittedDelivery === "guide"
      ? { state: dispatchState === "drained" ? "guided" : "steering" }
      : { state: "notRequested" };

  return {
    ...(intent.inputOrigin ? { inputOrigin: intent.inputOrigin } : {}),
    ...(intent.conversationQuotes ? { conversationQuotes: intent.conversationQuotes } : {}),
    ...(intent.botGroupSource ? { botGroupSource: intent.botGroupSource } : {}),
    sourceCommandId: intent.sourceCommandId,
    queueItemId: intent.queueItemId,
    clientId: intent.clientId,
    kind: intent.kind,
    // The message text of a goal can be the `/goal ...` display copy; admission already holds the canonical objective resolved by the runtime,
    // and persistence must prefer it to guarantee live/cold equivalence.
    text: intent.text ?? text,
    attachments: intent.attachmentRefs ?? [],
    ...(intent.modelSelection ? { modelSelection: intent.modelSelection } : {}),
    ...(intent.mode ? { mode: intent.mode } : {}),
    ...(intent.planEnabled !== undefined ? { planEnabled: intent.planEnabled } : {}),
    ...(intent.genUiContext !== undefined ? { genUiContext: intent.genUiContext } : {}),
    ...(intent.sharedContextRefs ? { sharedContextRefs: intent.sharedContextRefs } : {}),
    delivery: {
      requested: intent.requestedDelivery,
      admitted: intent.admittedDelivery,
      ...(intent.fallbackReasonCode ? { fallbackReasonCode: intent.fallbackReasonCode } : {}),
    },
    order: {
      admissionSeq: intent.admissionSeq,
      ...(intent.queuePosition !== undefined ? { queuePosition: intent.queuePosition } : {}),
    },
    steer,
    dispatch: { state: dispatchState },
    admittedAt: intent.admittedAt,
    ...(intent.highspeed ? { highspeed: intent.highspeed } : {}),
    ...(intent.provenance ? { provenance: intent.provenance } : {}),
    ...(intent.source ? { source: intent.source } : {}),
  };
}

/** Tighten group task authorization before tool execution; ordinary body text cannot change this trusted metadata marker. */
export async function ensureGroupTaskPermissionScope(
  store: SessionStorePort | undefined,
  sessionId: SessionId,
  intent: TurnInputIntentMetadata | undefined,
): Promise<void> {
  if (!intent?.botGroupSource) return;
  if (!store) throw new Error("Group task permission scope requires persistence");
  const session = await store.getSession(sessionId);
  if (!session) throw new Error("Group task permission scope requires a persisted session");
  if (session.permission?.scope === "session") return;
  await store.updateSession({
    id: sessionId,
    permission: { version: 1, scope: "session", mode: "build" },
  });
}

/** Propagated only along the causal trace of the current execution, and not inferred from the last-used end of the session. */
export const TELEMETRY_INPUT_ORIGIN_ATTRIBUTE = "telemetry.inputOrigin";
export function telemetryInputOrigin(
  intent: TurnInputIntentMetadata | undefined,
  attributes?: Record<string, string | number | boolean>,
): "desktop" | "mobile" | undefined {
  const value = intent?.inputOrigin ?? attributes?.[TELEMETRY_INPUT_ORIGIN_ATTRIBUTE];
  return value === "desktop" || value === "mobile" ? value : undefined;
}
export function backgroundBatchTelemetryAttributes(
  traces: readonly { attributes?: Record<string, string | number | boolean> }[],
): Record<string, string | number | boolean> {
  const origins = traces.map((trace) => telemetryInputOrigin(undefined, trace.attributes));
  const origin = origins[0];
  return {
    ...traces[0]?.attributes,
    [TELEMETRY_INPUT_ORIGIN_ATTRIBUTE]:
      // Only one background round is generated per batch; as long as it contains a phone trigger keep mobile, so batching does not swallow remote control stats.
      origins.includes("mobile")
        ? "mobile"
        : origin && origins.every((value) => value === origin)
          ? origin
          : "unknown",
  };
}

/** The admission ledger is the only source; the run round count changes with reopen/rollback and cannot be used as a message sequence number. */
export async function readFirstMessageAttribution(
  store: SessionStorePort | undefined,
  sessionID: SessionId,
  inputId: string | undefined,
  turnNumber: number,
): Promise<boolean | undefined> {
  if (!store?.getSessionInputById || !inputId) return undefined;
  // Read the current admission record only by primary key, to avoid scanning and decoding the whole session input for every message.
  const input = await store.getSessionInputById(inputId);
  if (!input || input.sessionID !== sessionID) return undefined;
  if (input.admittedSequence > 0) return false;
  // An old session may have only the admission records of the new version; the first one after migration must not be misreported as the first message of the session.
  // The persistent admission sequence number and the runtime turnNumber both start from 0, and the latter is used only to exclude existing old history.
  return input.admittedSequence === 0 && turnNumber === 0 ? true : undefined;
}
