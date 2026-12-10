// App-side context composition: query, change notification and model-request-metrics notification (the context-composition module).
// Spec: apps/spark-cli/docs/design/v2/model/context-composition.md §3.6;
// for model request metrics see docs/monitoring/conversation-telemetry-v4.md "Model request metrics".
//
// Do not create a logger at module top level: this file is reachable from the Renderer via sparkAgent, and createServiceLogger reading process.pid would white-screen.
import { Emitter, type Event } from "@spark/rpc";
import {
  V4_METHODS,
  V4_NOTIFICATIONS,
  modelRequestMetricsFactSchema,
  v4ConversationContextCompositionChangedSchema,
  v4ConversationContextCompositionParamsSchema,
  v4ConversationContextCompositionResultSchema,
  type ContextComposition,
  type ContextCompositionChangedEvent,
  type ModelRequestMetricsFact,
} from "@spark/shared/zcode-protocol-v4";
import type { ModelSelection } from "@spark/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { SparkAgentWorkspaceTarget } from "#src/spark-agent/sparkAgentPluginParams.js";
import type { ZCodeProtocolClient } from "#src/spark-agent/zcodeProtocolClient.js";

/** JSON-RPC method-not-found: the old CLI does not recognize the query method. */
const METHOD_NOT_FOUND_CODE = -32601;

export interface SparkAgentContextCompositionParams extends SparkAgentWorkspaceTarget {
  sessionId: string;
  /** The full model selection (including the thinking tier); when omitted the CLI uses the session's current model. A draft passes the model selected as reported by the Renderer. */
  modelSelection?: ModelSelection;
}

export interface ContextCompositionClientDeps {
  /** existing-only: when the workspace has no running CLI, throws a runtime-unavailable error and starts no process. */
  getExistingClient(target: SparkAgentWorkspaceTarget): Promise<ZCodeProtocolClient>;
  isRuntimeUnavailableError(error: unknown): boolean;
  resolveWorkspaceKey(target: SparkAgentWorkspaceTarget): string;
  logger: Pick<ServiceLogger, "debug">;
  /** Same-source notifications are handed to the session telemetry owner; the extension subscription is not changed. */
  onModelRequestMetrics?(target: SparkAgentWorkspaceTarget, fact: ModelRequestMetricsFact): void;
}

export interface ContextCompositionClient {
  getContextComposition(
    params: SparkAgentContextCompositionParams,
  ): Promise<ContextComposition | null>;
  onDidChange(target: SparkAgentWorkspaceTarget): Event<ContextCompositionChangedEvent>;
  onModelRequestMetrics(target: SparkAgentWorkspaceTarget): Event<ModelRequestMetricsFact>;
  /** Notification routing: a recognized method returns true (handled; the caller returns directly). */
  handleNotification(
    workspace: SparkAgentWorkspaceTarget,
    message: { method: string; params?: unknown },
  ): boolean;
  dispose(): void;
}

export function createContextCompositionClient(
  deps: ContextCompositionClientDeps,
): ContextCompositionClient {
  const changedEmitters = new Map<string, Emitter<ContextCompositionChangedEvent>>();
  const metricsEmitters = new Map<string, Emitter<ModelRequestMetricsFact>>();
  const emitterFor = <T>(map: Map<string, Emitter<T>>, target: SparkAgentWorkspaceTarget) => {
    const key = deps.resolveWorkspaceKey(target);
    let emitter = map.get(key);
    if (!emitter) {
      emitter = new Emitter<T>();
      map.set(key, emitter);
    }
    return emitter;
  };

  return {
    async getContextComposition(params) {
      const wire = v4ConversationContextCompositionParamsSchema.parse({
        sessionId: params.sessionId,
        ...(params.modelSelection ? { modelSelection: params.modelSelection } : {}),
      });
      let client: ZCodeProtocolClient;
      try {
        client = await deps.getExistingClient(params);
      } catch (error) {
        // existing-only: with no running CLI there is no in-memory session, handled as "session not in memory".
        if (deps.isRuntimeUnavailableError(error)) return null;
        throw error;
      }
      try {
        const result = await client.request(
          V4_METHODS.conversationContextComposition,
          wire,
          v4ConversationContextCompositionResultSchema,
        );
        return result.composition;
      } catch (error) {
        // The old CLI does not recognize the method: the UI shows "not supported in the current version" and it is not treated as an error.
        if (isMethodNotFoundError(error)) return null;
        throw error;
      }
    },
    onDidChange(target) {
      return emitterFor(changedEmitters, target).event;
    },
    onModelRequestMetrics(target) {
      return emitterFor(metricsEmitters, target).event;
    },
    handleNotification(workspace, message) {
      if (message.method === V4_NOTIFICATIONS.conversationContextCompositionChanged) {
        const parsed = v4ConversationContextCompositionChangedSchema.safeParse(message.params);
        if (parsed.success) emitterFor(changedEmitters, workspace).fire(parsed.data);
        // One per change, the same order of magnitude as the message stream, so only debug is logged.
        else deps.logger.debug(undefined, "Dropped an invalid context composition change notice");
        return true;
      }
      if (message.method === V4_NOTIFICATIONS.modelRequestMetrics) {
        const parsed = modelRequestMetricsFactSchema.safeParse(message.params);
        if (parsed.success) {
          deps.onModelRequestMetrics?.(workspace, parsed.data);
          emitterFor(metricsEmitters, workspace).fire(parsed.data);
        } else deps.logger.debug(undefined, "Dropped an invalid model request metric");
        return true;
      }
      return false;
    },
    dispose() {
      for (const emitter of changedEmitters.values()) emitter.dispose();
      changedEmitters.clear();
      for (const emitter of metricsEmitters.values()) emitter.dispose();
      metricsEmitters.clear();
    },
  };
}

function isMethodNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === METHOD_NOT_FOUND_CODE
  );
}
