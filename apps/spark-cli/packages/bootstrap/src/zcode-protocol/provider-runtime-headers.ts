import { requestVerificationTimeoutMessage } from "@spark/shared";
import { randomUUID } from "node:crypto";
import {
  zcodeProtocolMethods,
  zcodeProtocolNotifications,
  sparkProviderRuntimeHeadersResponseSchema,
  type SparkWorkspaceRef,
} from "@spark/shared";
import type { SparkAppOptions } from "../app/types.js";
import {
  ProtocolRequestError,
  protocolTraceFromTraceContext,
  type ZCodeProtocolAgentServerContext,
} from "./server-types.js";

// With no responder, the UI SDK timeout never starts; the port total time limit covers both queuing and credential resolution.
const PROVIDER_RUNTIME_HEADERS_TIMEOUT_MS = 180_000;
const CLIENT_REQUEST_TIMEOUT_CODE = -32022;

export function createProviderRuntimeHeadersPort(
  context: ZCodeProtocolAgentServerContext,
  workspace: SparkWorkspaceRef,
): NonNullable<SparkAppOptions["providerRuntimeHeadersPort"]> {
  return {
    shouldRefreshBeforeModelRequest() {
      // Whether an Account request enters auth is decided by the bound Model; not all accounts may be narrowed to the old Start ID.
      // Ordinary APIs do not enter this port; Team/Individual keep reusing the request-level auth contract.
      return true;
    },
    async refreshBeforeModelRequest(input) {
      const requestId = `${input.sessionId}:provider-runtime-headers:${randomUUID()}`;
      let result;
      try {
        result = await context.requestClient(
          zcodeProtocolMethods.interactionRequestProviderRuntimeHeaders,
          {
            // Concurrent requests in the same millisecond must not share a correlation key, or a pending answer would overwrite or cross-wire.
            requestId,
            sessionId: input.sessionId,
            turnId: input.turnId,
            workspace,
            modelSelection: { providerId: input.providerId, modelId: input.modelId },
            providerId: input.providerId,
            ...(input.accountAccess ? { accountAccess: input.accountAccess } : {}),
            ...(input.expectedAccountScope
              ? { expectedAccountScope: input.expectedAccountScope }
              : {}),
            ...(input.rejectedProjectTokenFingerprint
              ? { rejectedProjectTokenFingerprint: input.rejectedProjectTokenFingerprint }
              : {}),
            reason: input.reason,
          },
          sparkProviderRuntimeHeadersResponseSchema,
          {
            signal: input.abortSignal,
            trace: protocolTraceFromTraceContext(input.traceContext),
            timeoutMs: PROVIDER_RUNTIME_HEADERS_TIMEOUT_MS,
          },
        );
      } catch (error) {
        // A requestClient abort only cleans up the CLI wait; the Host still occupies the credential-resolution queue until timeout.
        // Only this port sends the cancel; other reverse RPC lifecycles are unchanged.
        const timedOut =
          error instanceof ProtocolRequestError && error.code === CLIENT_REQUEST_TIMEOUT_CODE;
        // Both the total time limit and an active stop must release the Host; otherwise the CLI has failed while the old request still occupies the queue.
        if (input.abortSignal?.aborted || timedOut) {
          context.notify({
            method: zcodeProtocolNotifications.providerRuntimeHeadersCancelled,
            trace: protocolTraceFromTraceContext(input.traceContext),
            params: { workspace, sessionId: input.sessionId, requestId },
          });
        }
        if (timedOut) {
          const timeoutError = new ProtocolRequestError(
            CLIENT_REQUEST_TIMEOUT_CODE,
            requestVerificationTimeoutMessage,
            error.data,
          );
          timeoutError.cause = error;
          throw timeoutError;
        }
        throw error;
      }
      if (!result.headersApplied) {
        // A runtime header refresh failure may come from a config read failure or missing credentials;
        // it must not be rewritten into a single failure text, or the real root cause would be hidden and the retry strategy misled.
        throw new ProtocolRequestError(
          -32031,
          result.errorMessage ??
            "Provider runtime headers were not applied before model request attempt.",
          {
            providerId: input.providerId,
            ...(input.rejectedProjectTokenFingerprint
              ? { rejectedProjectTokenFingerprint: input.rejectedProjectTokenFingerprint }
              : {}),
            reason: input.reason,
            workspaceKey: workspace.workspaceKey,
          },
        );
      }
      // The zcode-plan account auth material is per-request refreshed runtime config,
      // but the provider registry revision is workspace-level global state; under concurrent refreshes the later request advances the global revision,
      // so a global revision mismatch must no longer be misread as the current request headers not applied.
      return result;
    },
  };
}
