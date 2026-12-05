// ============================================================
// The child runtime's 'outward interaction' port derivation (the only exit)
// ============================================================
//
// A child runtime has two session-identity axes:
//   ledger identity sessionId - event persistence / transcript / trace / session store; the child uses its own;
//   routing identity          - every agent -> app reverse request (permission, AskUserQuestion, provider
//                        runtime headers); the child must use the parent's, up to the root session.
// The client knows only the root session; asking with the child session, the desktop finds no session, the response never goes out, and the child agent hangs dead.
//
// This rule used to be scattered across the child assembly points: core's subagent wrapped two private layers, while the dwf actor and the legacy
// workflow child passed appOptions' ports straight through - two wrong, one right. Here the derivation converges to one place, called by the
// **parent runtime** (`AgentRuntime.createChildClientPorts`), with `parentSessionId` filled by the parent itself, so
// no caller can supply a wrong value.

import type { PermissionBrokerPort, SessionId } from "../deps.js";
import type { ProviderRuntimeHeadersPort } from "../types.js";
import type { SubagentInteractionOriginContext } from "../../subagent/interaction-origin.js";
import { createSubagentInteractionBroker } from "./subagent-interaction-broker.js";

/** A runtime's port set facing the protocol client.*/
export interface ClientFacingPorts {
  permissionBroker?: PermissionBrokerPort;
  providerRuntimeHeadersPort?: ProviderRuntimeHeadersPort;
}

/**
 * The ownership facts needed to mint a child. `parentSessionId` is not here - only the parent runtime can provide it,
 * which is exactly the mechanical guarantee that the routing identity cannot be chosen wrong.
 */
export type ChildClientPortsContext = Omit<SubagentInteractionOriginContext, "parentSessionId">;

/**
 * Derive the child's outward ports from the parent's outward ports.
 *
 * - `providerRuntimeHeadersPort`: wrap a layer that rewrites the argument `sessionId` to the parent session (the main runtime reports its own
 *   session, see methods/model-runtime-headers.ts). With several nesting layers, the **outer writes last** (the layer closer to the client runs last),
 *   so the final value is necessarily the root session.
 * - `permissionBroker`: wrap a layer that rewrites `request.sessionId`, again outer-writes-last; `origin` keeps the innermost existing value,
 *   so the child agent's attribution is not wiped by an outer layer.
 */
export function deriveChildClientPorts(
  parent: ClientFacingPorts,
  context: ChildClientPortsContext & { parentSessionId: SessionId },
): ClientFacingPorts {
  return {
    ...(parent.permissionBroker === undefined
      ? {}
      : { permissionBroker: createSubagentInteractionBroker(parent.permissionBroker, context) }),
    ...(parent.providerRuntimeHeadersPort === undefined
      ? {}
      : {
          providerRuntimeHeadersPort: rerouteProviderRuntimeHeadersPort(
            parent.providerRuntimeHeadersPort,
            context.parentSessionId,
          ),
        }),
  };
}

/**
 * provider runtime headers are standalone reverse protocol requests, not mirrored through child events; the child session's sessionId is only CLI
 * internal bookkeeping, and the desktop subscribes only to the parent task's session, so refreshing account-credential headers must route by the parent session. The service layer
 * checks whether the request model matches the parent session's current model, and on mismatch only syncs this header without switching the parent session to the child model.
 */
function rerouteProviderRuntimeHeadersPort(
  parentPort: ProviderRuntimeHeadersPort,
  parentSessionId: SessionId,
): ProviderRuntimeHeadersPort {
  return {
    shouldRefreshBeforeModelRequest(input) {
      return parentPort.shouldRefreshBeforeModelRequest?.(input) ?? true;
    },
    refreshBeforeModelRequest(input) {
      return parentPort.refreshBeforeModelRequest({ ...input, sessionId: parentSessionId });
    },
  };
}
