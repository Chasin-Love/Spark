import type {
  PermissionBrokerPort,
  PermissionBrokerRequest,
  PermissionBrokerRequestOptions,
} from "../deps.js";
import {
  buildSubagentInteractionOrigin,
  type SubagentInteractionOriginContext,
} from "../../subagent/interaction-origin.js";

export interface SubagentInteractionBrokerContext extends SubagentInteractionOriginContext {
  parentToolCallId?: PermissionBrokerRequest["toolCallId"] | string;
}

type BrokerResponse = ReturnType<PermissionBrokerPort["requestPermission"]>;

export function createSubagentInteractionBroker(
  parentBroker: PermissionBrokerPort,
  context: SubagentInteractionBrokerContext,
): PermissionBrokerPort {
  return {
    requestPermission(
      request: PermissionBrokerRequest,
      options?: PermissionBrokerRequestOptions,
    ): BrokerResponse {
      // Fix reason: a child agent's permission / AskUserQuestion / ExitPlanMode all need the parent task's UI response;
      // the broker request routes out to the parent session, and origin keeps the child attribution so the UI and logs can tell where it came from.
      // Contract (2026-09-17 review): registered is just a property hung on the Promise; this function must return the parent broker's
      // response object as-is - never made async or rewrapped with .then, or the signal is silently lost, the executor falls back to the synchronous-registration assumption, and
      // the 'confirmation window visible but deferred unregistered' race returns. subagent-interaction-broker.test.ts guards that identity.
      //
      // This wrapping stacks. `sessionId` is rewritten last by the **outer** layer (the one closer to the client),
      // so any depth lands on the root session; `origin` conversely keeps the **inner** layer's existing value,
      // so attribution is always the child agent that truly initiated the request, never overwritten by a middle layer.
      return parentBroker.requestPermission(
        {
          ...request,
          sessionId: context.parentSessionId,
          origin: request.origin ?? buildSubagentInteractionOrigin(context, request.turnId),
        },
        options,
      );
    },
  };
}
