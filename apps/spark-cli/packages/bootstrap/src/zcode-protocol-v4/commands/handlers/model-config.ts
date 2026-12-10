// The model-config command group: switchModelConfig (moved from the old server-operations.switchModelConfig semantics)
// + switchCollaborationMode (additive, UI mode selector)
// + applyRequestedSessionConfig (shared consumer of createSession.config).
// One file per command group: handler pure function (host, envelope) -> CommandResult|undefined,
// decision logic driving core directly (app.setModel / app.setMode / runtime.emit*), never through old-protocol ops.
import type { CollaborationMode, ModelSelection } from "@spark/contracts";
import type {
  CommandEnvelope,
  CommandPayloadMap,
  CommandResult,
} from "@spark/shared/zcode-protocol-v4";
import { V4CommandNoopError } from "../../v4-gateway.js";
import { runSessionModelConfigMutation } from "../../model-config-mutation.js";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost, V4SessionRecordView } from "../types.js";

/** The noop reasonCode of a same-value switch. */
const CONFIG_UNCHANGED = "config.unchanged";

/**
 * The target Provider is not in the current Environment Registry. The Gateway maps it to a failed ACK;
 * the caller needs to refresh the Provider Config of the current Environment, not to re-push a Host Snapshot to the Worker.
 */
class V4ProviderNotInRegistryError extends Error {
  readonly reasonCode = "provider.notInRegistry";
  constructor(providerId: string) {
    super(`provider "${providerId}" is not in the workspace model registry`);
  }
}

/**
 * Before switching models, confirm the target Provider already exists in the current Environment Registry. `applied:false` converts to
 * a structured domain error (gateway -> failed ACK). Keeps the old Entry behavior when the Host capability is not injected.
 */
async function ensureProviderClientReady(
  host: V4CommandCoreHost,
  sessionId: string,
  providerId: string,
): Promise<void> {
  if (!host.ensureProviderAvailable) return;
  const outcome = await host.ensureProviderAvailable(sessionId, providerId);
  if (!outcome.available && outcome.reason === "provider_not_in_registry") {
    throw new V4ProviderNotInRegistryError(providerId);
  }
  // Remaining reasons like session_not_found: requireRecord already validated on the handler side, theoretically unreachable;
  // the fallback does not throw (letting the later setModel walk its existing path/error), avoiding swallowing the real location.
}

function createModelSelection(provider: string, model: string, thought: string | undefined) {
  return {
    providerId: provider,
    modelId: model,
    ...(thought ? { options: { reasoningLevel: thought } } : {}),
  };
}

function readActualThought(
  record: V4SessionRecordView,
  fallbackSelection?: ModelSelection,
): string {
  const thought = record.app.getThoughtLevel();
  if (thought !== undefined) return thought;
  return fallbackSelection?.options?.reasoningLevel ?? "";
}

/** The switchCollaborationMode command value domain (same source as command.ts z.enum; auto, not user-switchable, excluded). */
const SWITCHABLE_MODES: ReadonlySet<string> = new Set(["build", "edit", "plan", "yolo", "guarded"]);

/**
 * switchModelConfig: switches the session model selection. Cross-model, app.setModel swaps provider client + model;
 * same-model, only thought is an explicit thinking-depth switch, then ModelSelected is re-emitted - the v4 projection config area
 * update and the mid-way modelChange marker both rely on this event (reducer onModelSelected).
 *
 * Behavior-equivalence note: the old-protocol path had no active turn guard (switching allowed mid-run); kept consistent here, none added.
 */
async function switchModelConfig(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["switchModelConfig"];
  const record = requireRecord(host, envelope.sessionId);
  return runSessionModelConfigMutation(record.app, async () => {
    // previous must be snapshotted inside the serialization critical section, before setModel. A registry fallback may queue ahead of this command;
    // reading before queueing would get a stale previous and split noop/event order from the runtime truth.
    const previousSelection = record.app.runtime.getSessionModelSelection();
    const previousModelSelection =
      previousSelection &&
      createModelSelection(
        previousSelection.providerId,
        previousSelection.modelId,
        previousSelection.options?.reasoningLevel,
      );
    const previousThought = readActualThought(record, previousSelection);
    const modelIdentityChanged =
      previousSelection?.providerId !== payload.provider ||
      previousSelection?.modelId !== payload.model;
    const requestedThought = payload.thought.trim();
    const thoughtChanged =
      Boolean(requestedThought) && requestedThought !== previousSelection?.options?.reasoningLevel;
    // Same-value switch closure: hitting the runtime current value -> noop ACK (config.unchanged),
    // never silently swallowed as accepted - after seed alignment "UI displayed value = runtime truth" holds,
    // and the client uses it to tell "already effective" from "this was already the value".
    if (!modelIdentityChanged && !thoughtChanged) {
      throw new V4CommandNoopError(CONFIG_UNCHANGED);
    }
    // Before setModel, confirm with the current Environment Registry that the target Provider is usable.
    await ensureProviderClientReady(host, record.app.sessionId, payload.provider);
    let actualThought = previousThought;
    let nextModelSelection: ModelSelection;
    if (modelIdentityChanged) {
      // Reason: switching the model first and writing the level second would leave a half-change when the second step fails. The full selection is validated
      // once by facade and saved; it only changes later session choices, never touching the frozen Model/Submission of the running turn and queue.
      // An empty level comes from a compatibility caller; the identity entry would leave a sparse selection and still fail when publishing ModelSelected.
      // Before modifying, fill the default level from the target Registry metadata, neither inheriting the old model level nor updating in two steps.
      const targetThought =
        requestedThought ||
        record.app.getModelOption?.({
          providerId: payload.provider,
          modelId: payload.model,
        })?.reasoning?.defaultLevel;
      nextModelSelection = createModelSelection(payload.provider, payload.model, targetThought);
      const result = await record.app.setModel(nextModelSelection);
      actualThought = targetThought || result.thoughtLevel || readActualThought(record);
    } else {
      // Same provider/model means the user explicitly switched thought; an invalid value fails before any model change.
      const result = await record.app.setThoughtLevel(requestedThought);
      actualThought = result.thoughtLevel;
      nextModelSelection = createModelSelection(payload.provider, payload.model, actualThought);
    }
    await record.app.runtime.emitModelSelected({
      modelSelection: nextModelSelection,
      ...(actualThought ? { effectiveReasoningLevel: actualThought } : {}),
      previousModelSelection,
      supportedThoughtLevels: record.app.listThoughtLevels(),
      // The trace chain structure passes through from record (the session root trace); the command layer does not start an unrelated traceId.
      traceContext: record.traceContext,
    });
    return undefined;
  });
}

/**
 * switchCollaborationMode: switches the agent collaboration mode (plan/build/edit/yolo).
 * app.setMode uniformly updates the independent execution state, persists and publishes SessionModeChanged,
 * and the command layer no longer re-emits a second event;
 * the v4 projection reducer onSessionModeChanged updates config.mode from it.
 * Same-value switch -> noop ACK: a silent return undefined would be treated as accepted, and if the projection seed is missing
 * it stacks into the user-visible problem of "clicking full access does nothing" - the CLI thinks it is already yolo and
 * returns early, while the projection stays at seed build and the client cannot tell. So an explicit ACK is required.
 */
async function switchCollaborationMode(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["switchCollaborationMode"];
  const record = requireRecord(host, envelope.sessionId);
  const mode = payload.mode as CollaborationMode;
  const previousMode = record.app.getMode();
  if (previousMode === mode && !record.app.runtime.getPlanEnabled()) {
    throw new V4CommandNoopError(CONFIG_UNCHANGED);
  }
  await record.app.setMode(mode);
  return undefined;
}

/**
 * Shared consumer of createSession.config ("createSession.config must be consumed"):
 * merged as "request config overrides runtime defaults", effective only on the parts different from the runtime current value,
 * re-emitting the same events as the switch commands (ModelSelected / SessionModeChanged) - the log is self-sufficient,
 * and the projection closes through the existing reducer, not depending on a second write path.
 *
 * Why events instead of directly changing the seed: the publisher was already created during createSessionRecord event wiring,
 * and the seed read the runtime defaults before the request config was applied; event re-emission both corrects the projection and puts
 * the fact of "which model the first send uses" into the log (recoverable by cold-recovery replay). When prev is empty on first selection,
 * the reducer produces no modelChange marker (onModelSelected "first selection does not count as a switch"), no noise rows.
 *
 * Partial-failure semantics: the session was created successfully, and a config apply failure should not implicate createSession (a record leak
 * is not worth a failed ACK) - the caller catches and degrades to warn, the session keeping runtime defaults.
 */
export async function applyRequestedSessionConfig(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  config: NonNullable<CommandPayloadMap["createSession"]["config"]>,
): Promise<void> {
  await runSessionModelConfigMutation(record.app, async () => {
    const previousSelection = record.app.runtime.getSessionModelSelection();
    const previousModelSelection =
      previousSelection &&
      createModelSelection(
        previousSelection.providerId,
        previousSelection.modelId,
        previousSelection.options?.reasoningLevel,
      );
    const previousThought = readActualThought(record, previousSelection);
    const requestedSelection = config.modelSelection;
    const targetProvider =
      requestedSelection?.providerId ?? config.provider?.trim() ?? previousSelection?.providerId;
    const targetModel =
      requestedSelection?.modelId ?? config.model?.trim() ?? previousSelection?.modelId;
    const targetThought =
      requestedSelection?.options?.reasoningLevel ?? config.thought?.trim() ?? "";
    const modelIdentityChanged =
      targetProvider !== previousSelection?.providerId ||
      targetModel !== previousSelection?.modelId;
    const thoughtChanged =
      Boolean(targetThought) &&
      targetThought !==
        (requestedSelection ? previousSelection?.options?.reasoningLevel : previousThought);
    if (targetProvider && targetModel && (modelIdentityChanged || thoughtChanged)) {
      // When the first-send Provider is not in the Registry, provider.notInRegistry is thrown, caught at createSession and degraded to
      // warn (the session keeps runtime defaults, creation not implicated), semantically consistent with existing config apply failures.
      await ensureProviderClientReady(host, record.app.sessionId, targetProvider);
      let actualThought = previousThought;
      if (modelIdentityChanged) {
        const result = await record.app.setModel(`${targetProvider}/${targetModel}`);
        actualThought = result.thoughtLevel ?? readActualThought(record);
      }
      if (targetThought && record.app.listThoughtLevels().includes(targetThought)) {
        const result = await record.app.setThoughtLevel(targetThought);
        actualThought = result.thoughtLevel;
      } else if (requestedSelection?.options?.reasoningLevel) {
        // An explicit option of a formal structured Selection must fail-closed; only the old flat config
        // keeps the published compatibility behavior of "use the default when the target does not support it".
        await record.app.setThoughtLevel(targetThought);
      }
      if (modelIdentityChanged || actualThought !== previousThought) {
        // A draft prewarm config may carry the previous model thought. When the target model does not support it, keep
        // the compatible level setModel already resolved, still publishing the target-model event, avoiding a runtime/projection-split session.
        await record.app.runtime.emitModelSelected({
          modelSelection: createModelSelection(
            targetProvider,
            targetModel,
            targetThought && record.app.listThoughtLevels().includes(targetThought)
              ? targetThought
              : undefined,
          ),
          ...(actualThought ? { effectiveReasoningLevel: actualThought } : {}),
          previousModelSelection,
          supportedThoughtLevels: record.app.listThoughtLevels(),
          traceContext: record.traceContext,
        });
      }
    }
  });

  // mode: payload.config.mode is a wide string (schema default compatibility); the value domain closes here.
  const mode = config.mode;
  if ((mode && SWITCHABLE_MODES.has(mode)) || config.planEnabled !== undefined) {
    await record.app.runtime.setExecutionState(
      {
        ...(mode && SWITCHABLE_MODES.has(mode) ? { mode } : {}),
        ...(config.planEnabled !== undefined ? { planEnabled: config.planEnabled } : {}),
      },
      record.traceContext,
    );
  }

  // followupMode: the runtime default is queue (projection initial value the same); only a non-default value needs an explicit write -
  // runtime.setFollowupMode has no same-value guard (appends an event unconditionally), and explicitly passing "queue" would produce an idle-spin delta.
  if (config.followupMode && config.followupMode !== "queue") {
    await record.app.setFollowupMode(config.followupMode);
  }
}

export const modelConfigHandlers = { switchModelConfig, switchCollaborationMode };
