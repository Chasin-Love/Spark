import {
  modelDescriptorOf,
  type ModelRequestSessionType,
  type ModelRetryBudget,
} from "@spark/contracts";
import {
  CoreErrorType,
  createCoreError,
  getCurrentModelInvocationContext,
  runWithModelInvocationContext,
  type Model,
  type ModelInvocationContext,
  type ModelRequest,
} from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { RuntimeModelFactoryInput } from "../types.js";
import {
  resolveModelRequestSessionTypeFromTaskType,
  resolveModelRetryBudgetFromTaskType,
} from "./model-request-session-type.js";
import { moneyCapBlockForProvider } from "../../usage/spark-usage-ledger.js";
import { getOffPeakModelBinding } from "../off-peak/model-binding.js";
import { readSessionFeatures } from "../session-features/contract.js";

export function createRuntimeModel(
  runtime: AgentRuntimeInternal,
  input: Omit<RuntimeModelFactoryInput, "selection"> & {
    selection: RuntimeModelFactoryInput["selection"] | undefined;
    scope?: "session" | "workspace";
    /**
     * Overrides the taskType-resolved retry budget, bound only to the handle created this time; does not enter the Factory input.
     * Currently only an execution-scope Selection carrying a selectionFallback declaration uses single-attempt.
     */
    retryBudget?: ModelRetryBudget;
  },
): Model {
  const { retryBudget, scope = "session", ...factoryInput } = input;
  // An unbound Session may restore history; only the execution entry rejects a missing selection, and the Factory contract stays strict.
  if (!factoryInput.selection) {
    throw createCoreError(CoreErrorType.ConfigurationError, "Select a model before continuing", {
      recoverable: true,
    });
  }
  const model = withRuntimeInvocationLayer(
    runtime,
    runtime.modelFactory({ ...factoryInput, selection: factoryInput.selection }),
    scope === "workspace"
      ? "other"
      : resolveModelRequestSessionTypeFromTaskType(runtime.config.taskType),
    retryBudget,
    // A workspace-standalone request borrows some session's runtime in the same workspace, and must not carry that session's capability tags.
    scope !== "workspace",
  );
  return getOffPeakModelBinding(input.requestDependencies)?.wrap(model) ?? model;
}

/**
 * The runtime-layer call context.
 *
 * The admission port and retry budget answer 'who is calling' (which governor this runtime belongs to, how many retries are allowed), not
 * 'why it is calling' (agent step / web_search / compact / title). Design gap: if they were injected only in the turn step's
 * call context, the nine call sites that set only 'why' - WebSearch / WebFetch handling / compression / title sidecar etc. - all bypassed the gate,
 * and in measured scenarios the governor could not see two-thirds of the 429s. Now these two fields are bound once at the handle
 * factory; `withModelInvocationContext`'s merge order lets this layer override the call layer, with no per-call escape hatch:
 * a runtime that wants to be outside the gate simply does not carry an admission port.
 */
function withRuntimeInvocationLayer(
  runtime: AgentRuntimeInternal,
  model: Model,
  sessionType: ModelRequestSessionType,
  retryBudget: ModelRetryBudget | undefined,
  includeSessionFeatures: boolean,
): Model {
  const layer: ModelInvocationContext = {
    // Reason: title, Memory and tool calls once overwrote other by purpose, losing the host classification.
    // The session type is bound uniformly on the handle; a workspace-standalone request stays other even when it borrows a session runtime.
    modelRequestSessionType: sessionType,
    // An execution handle with a fallback declaration passes single-attempt explicitly; the rest keep the taskType default budget.
    modelRetryBudget: retryBudget ?? resolveModelRetryBudgetFromTaskType(runtime.config.taskType),
    ...(runtime.modelRequestAdmission === undefined
      ? {}
      : { modelRequestAdmission: runtime.modelRequestAdmission }),
  };
  // Session capability tags can grow mid-session, and the turn model and the subagent's reused parent handle are both long-held, so each call
  // reads the owner's current set instead of storing a snapshot at handle creation. undefined is written explicitly, so the call layer cannot smuggle another value in.
  return withOutermostRuntimeLayer(model, () => {
    const features = includeSessionFeatures ? readSessionFeatures(runtime) : [];
    return {
      ...layer,
      modelRequestSessionFeatures: features.length === 0 ? undefined : features,
    };
  });
}

/**
 * Whether a runtime layer is already in effect on this call chain (the outer one = the runtime that truly initiated the call).
 *
 * Fix reason: when a subagent inherits the parent model it reuses the handle the parent runtime handed out (`createInheritedSubagentModelFactory`),
 * and that handle already carries the parent's runtime layer. After the child runtime wrapped another layer, the 'this layer overrides the call layer' merge order
 * let the parent layer - closer to the adapter - override the child layer: the child runtime's admission port, retry budget and session type all went dead: the subagent's requests carried the parent's
 * observer (no queueing, no Retry-After), and the session type was marked main. Runtime layers therefore changed to **outermost wins**:
 * when the outer layer is in effect the inner passes through unchanged; 'runtime layer overrides call layer' is unchanged.
 *
 * The marker lives on the call context itself (a module-private Symbol key), not in another AsyncLocalStorage: the inner layer may be
 * called **later** - the off-peak-wrapped streamText is an async generator that calls the inner layer only at the first next(), after the await ticket swap.
 * Only the call context crosses the next() boundary via `runWithModelInvocationContext`'s iterator wrapping;
 * a standalone ALS is already empty at that moment, and the parent layer would override the child again (MR !3127 review CR-01). The other wrapping layers merge the context as
 * `{ ...current, ...own }`, and object spread carries Symbol keys, so the marker travels all the way to the inner layer.
 */
const RUNTIME_LAYER_APPLIED: unique symbol = Symbol("runtimeLayerApplied");

type MarkedInvocationContext = ModelInvocationContext & { [RUNTIME_LAYER_APPLIED]?: true };

function withOutermostRuntimeLayer(
  model: Model,
  resolveLayer: () => ModelInvocationContext,
): Model {
  const call = <T>(run: () => T): T => {
    const current = getCurrentModelInvocationContext() as MarkedInvocationContext | undefined;
    if (current?.[RUNTIME_LAYER_APPLIED] === true) return run();
    const marked: MarkedInvocationContext = {
      ...current,
      ...resolveLayer(),
      [RUNTIME_LAYER_APPLIED]: true,
    };
    return runWithModelInvocationContext(marked, run);
  };
  const wrapped: Model = {
    providerId: model.providerId,
    modelId: model.modelId,
    displayName: model.displayName,
    properties: model.properties,
    requestCapabilities: model.requestCapabilities,
    optionSpecs: model.optionSpecs,
    options: model.options,
    bind(options) {
      return withOutermostRuntimeLayer(model.bind(options), resolveLayer);
    },
    generateText(request) {
      const capBlock = moneyCapBlockForProvider(String(model.providerId));
      if (capBlock) throw createCoreError(CoreErrorType.ConfigurationError, capBlock, { recoverable: true });
      return call(() => model.generateText(request));
    },
    streamText(request) {
      const capBlock = moneyCapBlockForProvider(String(model.providerId));
      if (capBlock) throw createCoreError(CoreErrorType.ConfigurationError, capBlock, { recoverable: true });
      return call(() => model.streamText(request));
    },
  };
  return Object.freeze(wrapped);
}

export function withModelInvocationContext(
  model: Model,
  createContext: (request: ModelRequest) => ModelInvocationContext,
): Model {
  const wrapped: Model = {
    ...modelDescriptorOf(model),
    bind(options) {
      return withModelInvocationContext(model.bind(options), createContext);
    },
    generateText(request) {
      return runWithModelInvocationContext(
        { ...getCurrentModelInvocationContext(), ...createContext(request) },
        () => model.generateText(request),
      );
    },
    streamText(request) {
      return runWithModelInvocationContext(
        { ...getCurrentModelInvocationContext(), ...createContext(request) },
        () => model.streamText(request),
      );
    },
  };
  return Object.freeze(wrapped);
}
