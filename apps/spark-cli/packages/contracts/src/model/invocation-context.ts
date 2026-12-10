import type { RequestVerificationReason } from "@spark/shared";
import { AsyncLocalStorage } from "node:async_hooks";
import type { SparkProviderAccountAccess } from "@spark/shared";
import type { ModelApiCallObservation } from "../telemetry/index.js";
import type { TraceContext } from "../tracing/tracer.js";
import type {
  ModelRequestAdmission,
  ModelRequestSessionType,
  ModelRetryBudget,
  ModelStatusSink,
  ModelStreamRecoveryStatus,
} from "./index.js";

/**
 * The capability labels the session has used; the adapter writes them into the attribution header `x-zcode-session-features`
 * （docs/design/v2/model/session-features-header.md）。
 * Vocabulary append-only, never renamed; deprecated labels keep their constants, names are never reused. Values must be lowercase snake_case.
 */
export const ModelRequestSessionFeature = {
  /** Model code called the browser runtime through node_repl, win or fail; the old path (the core built-in js tool) is not marked. */
  BrowserUse: "browser_use",
  /** Model code called the Computer Use runtime through node_repl, or called the legacy computer-use MCP tool, win or fail. */
  ComputerUse: "computer_use",
  /**
   * The official command endpoint received a request from this session to create a Sites deployment (`POST /api/v1/sites/{siteId}/deployments`),
   * regardless of outcome.
   */
  SiteDeploy: "site_deploy",
  /** The model called ToolSearch (named LocalToolSearch in local mode) and it succeeded. */
  ToolSearchCalled: "tool_search_called",
  /** The ToolSearch mode actually in effect for the main-loop request is local. */
  ToolSearchLocal: "tool_search_local",
  /** The ToolSearch mode actually in effect for the main-loop request is native. */
  ToolSearchNative: "tool_search_native",
  /** The model called CreateWorkflow and successfully started a background run. */
  WorkflowAuto: "workflow_auto",
  /**
   * The model called CreateWorkflow and it settled, win or fail; permission refusals (permission_denied) and unregistered tools
   * (tool_not_found) do not count. A successful start appears together with WorkflowAuto.
   */
  WorkflowAutoAttempt: "workflow_auto_attempt",
  /** The user-typed built-in `/workflow` command was expanded into a workflow template. */
  WorkflowCmd: "workflow_cmd",
} as const;

export type ModelRequestSessionFeature =
  (typeof ModelRequestSessionFeature)[keyof typeof ModelRequestSessionFeature];

const MODEL_REQUEST_SESSION_FEATURE_VALUES: ReadonlySet<string> = new Set(
  Object.values(ModelRequestSessionFeature),
);

export function isModelRequestSessionFeature(value: unknown): value is ModelRequestSessionFeature {
  return typeof value === "string" && MODEL_REQUEST_SESSION_FEATURE_VALUES.has(value);
}

/**
 * Call-level execution information between Runtime and Adapter.
 *
 * It is not part of the business ModelRequest, and ordinary callers may not change the Provider or model identity from it.
 * Runtime sets it only at the unified model call boundary; the Adapter reads it within the same async call chain.
 */
export interface ModelInvocationContext {
  metadata?: Record<string, unknown>;
  modelCall?: ModelApiCallObservation;
  modelRequestSessionType?: ModelRequestSessionType;
  /**
   * The capability labels this session has used; the runtime layer reads the owner current set on every call. The Adapter writes the controlled attribution
   * header, provider static headers may not override it, and nothing is sent when absent or empty.
   */
  modelRequestSessionFeatures?: readonly ModelRequestSessionFeature[];
  /** The retry-budget tier; runtime decides it by taskType, and the adapter relaxes the give-up condition of transient failures accordingly. */
  modelRetryBudget?: ModelRetryBudget;
  /** The admission port; runtime brings it in from deps, and the adapter acquires before each attempt. */
  modelRequestAdmission?: ModelRequestAdmission;
  statusSink?: ModelStatusSink;
  traceContext?: TraceContext;
  streamIdleTimeoutRetryNumber?: number;
  streamRecovery?: ModelStreamRecoveryStatus;
  preserveProviderStreamBoundaries?: boolean;
  refreshRuntimeHeadersBeforeAttempt?: (input: {
    accountAccess?: SparkProviderAccountAccess;
    expectedAccountScope?: string;
    rejectedProjectTokenFingerprint?: string;
    attempt: number;
    reason?: RequestVerificationReason;
    abortSignal?: AbortSignal;
    providerId: string;
    modelId: string;
    traceContext?: TraceContext;
  }) => Promise<{
    headersApplied: boolean;
    requestAuth?: ModelRequestAuth;
  }>;
}

/** The dynamic auth material the Adapter uses for a single physical request attempt. */
export interface ModelRequestAuth {
  accountScope?: string;
  apiKey?: string;
  apiKeyId?: string;
  headers?: Record<string, string>;
}

export interface ModelRequestAuthSourceInput {
  attempt: number;
  abortSignal?: AbortSignal;
  providerId: string;
  modelId: string;
  traceContext?: TraceContext;
}

/** The execution-scope auth source bound at Model creation and resolved before each physical request attempt. */
export interface ModelRequestAuthSource {
  resolve(input: ModelRequestAuthSourceInput): Promise<ModelRequestAuth | undefined>;
}

export interface ModelRequestDependencies {
  /** The attribute being present means the current Model must obtain request-level auth; a missing Source is fail-closed the same way. */
  requestAuth?: {
    source?: ModelRequestAuthSource;
  };
}

const modelInvocationStorage = new AsyncLocalStorage<ModelInvocationContext>();

export function getCurrentModelInvocationContext(): ModelInvocationContext | undefined {
  return modelInvocationStorage.getStore();
}

export function runWithModelInvocationContext<T>(context: ModelInvocationContext, run: () => T): T {
  const result = modelInvocationStorage.run(context, run);
  if (!isAsyncIterable(result)) return result;

  const source = result;
  return {
    [Symbol.asyncIterator]() {
      const iterator = source[Symbol.asyncIterator]();
      return {
        next: (value?: unknown) =>
          modelInvocationStorage.run(context, () => iterator.next(value as never)),
        return: (value?: unknown) =>
          modelInvocationStorage.run(context, () =>
            iterator.return
              ? iterator.return(value as never)
              : Promise.resolve({ done: true, value }),
          ),
        throw: (error?: unknown) =>
          modelInvocationStorage.run(context, () =>
            iterator.throw ? iterator.throw(error) : Promise.reject(error),
          ),
      };
    },
  } as T;
}

function isAsyncIterable(value: unknown): value is AsyncIterable<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Symbol.asyncIterator in value &&
    typeof (value as AsyncIterable<unknown>)[Symbol.asyncIterator] === "function"
  );
}
