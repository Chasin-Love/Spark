import { createHash } from "node:crypto";
import {
  EXTENSION_FULL_ACCESS_MODE,
  ExtensionError,
  type SessionResolveInteractionInput,
  type SessionResolveInteractionResult,
  type SessionSetPermissionModeInput,
  type SessionSetPermissionModeResult,
} from "@spark/shared/extension-host";
import {
  PERMISSION_FULL_ACCESS_OPTION_ID,
  type CommandAck,
  type PendingInteraction,
} from "@spark/shared/forge-protocol-v4";
import type { AppSessionRef } from "@spark/session-control/contracts";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { ISparkAgentService } from "#src/spark-agent/sparkAgent.js";
import { withTrustedSparkAgentV4Connection } from "#src/spark-agent/sparkAgentConnectionScope.js";
import {
  assertV4CommandAckOk,
  createHostCommandEnvelope,
  sendHostCasCommandV4,
} from "#src/spark-agent/forgeV4HostCommand.js";
import type { CapabilityCallContext } from "#src/extensions/capabilityTypes.js";
import type { PluginProjects } from "#src/extensions/pluginProjects.js";
import type { SessionInteractionsRead, SessionReads } from "#src/extensions/sessionReads.js";
import type { SessionAuditDetails, SessionsBackend } from "#src/extensions/sessionsBackend.js";

// Plugins answer approvals, questions and switch permission mode (docs/plugins/extension-host.md section 17.12, P3e).
//
//   resolveInteraction / setPermissionMode --> gateway (the declaration, protocol and authorization of sessions.write already checked)
//     └─ sessionsBackend.run (generation and authorization fence, audit)
//          ├─ reads.readInteractions: resolve the session + range check (plugin project) + current snapshot (mirror)
//          ├─ full access additionally checks sessions.fullAccess (declaration -> not-declared, authorization -> not-granted)
//          └─ V4 commands (the same set as the UI): resolveInteraction / switchCollaborationMode
//               clientId = extension:<pluginId>; the CLI is the only source of truth, first come first served
//
// No timeout is added: the snapshot comes from the session mirror (event-driven); the result of a command is whatever the CLI's receipt says.

export type FullAccessState = "granted" | "not-declared" | "not-granted";

export interface SessionControlsDeps {
  agent: ISparkAgentService | undefined;
  reads: SessionReads;
  sessions: SessionsBackend;
  pluginProjects: Pick<PluginProjects, "projectIds">;
  /** The plugin's full-access state: did the manifest declare sessions.fullAccess, and did the user grant it. */
  fullAccess(pluginId: string): FullAccessState;
  logger: Pick<ServiceLogger, "info" | "warn">;
}

export interface SessionControls {
  /** Whether the session is in the calling plugin's project; throws forbidden when not (shared by the subscription and the two calls). */
  assertScope(pluginId: string, session: AppSessionRef): Promise<void>;
  /** The full-access check (shared by setPermissionMode, resolveInteraction choosing fullAccess, and createSession with yolo). */
  assertFullAccess(pluginId: string): void;
  resolveInteraction(
    call: CapabilityCallContext,
    input: SessionResolveInteractionInput,
  ): Promise<SessionResolveInteractionResult>;
  setPermissionMode(
    call: CapabilityCallContext,
    input: SessionSetPermissionModeInput,
  ): Promise<SessionSetPermissionModeResult>;
}

const RESOLVE = "sessions.resolveInteraction";
const SET_MODE = "sessions.setPermissionMode";

/** The choice of the answer (only the kind is recorded, not the content): permission records the option kind or fullAccess; userInput records the action. */
function choiceOf(
  interaction: PendingInteraction,
  answer: SessionResolveInteractionInput["answer"],
): string | undefined {
  if (interaction.payload.kind === "permission") {
    if (answer.optionId === PERMISSION_FULL_ACCESS_OPTION_ID) return "fullAccess";
    return interaction.payload.options.find((option) => option.optionId === answer.optionId)?.kind;
  }
  if (interaction.payload.kind === "userInput") {
    if (answer.action === "decline") return "decline";
    if (answer.action === "cancel") return "cancel";
    return "answer";
  }
  return undefined;
}

export function createSessionControls(deps: SessionControlsDeps): SessionControls {
  const assertScope = async (pluginId: string, session: AppSessionRef) => {
    const projectId = session.project?.projectId;
    const allowed = await deps.pluginProjects.projectIds(pluginId);
    if (!projectId || !allowed.has(projectId))
      throw new ExtensionError(
        "forbidden",
        "approvals and permission modes are only available for sessions in the plugin's project",
      );
  };

  const assertFullAccess = (pluginId: string) => {
    const state = deps.fullAccess(pluginId);
    if (state === "not-declared")
      throw new ExtensionError(
        "not-declared",
        "full access needs sessions.fullAccess; declare it in extension.grants",
      );
    if (state === "not-granted")
      throw new ExtensionError("not-granted", "sessions.fullAccess is not granted");
  };

  const agentOf = () => {
    if (!deps.agent) throw new ExtensionError("unavailable", "session control is unavailable");
    return deps.agent;
  };

  /** The CLI rejects the command: only the receipt status and reasonCode are logged, and the extension receives unavailable. */
  const rejected = (capability: string, ack: CommandAck) => {
    deps.logger.warn(
      undefined,
      `${capability} rejected status=${ack.status} reason=${ack.reasonCode ?? "none"}`,
    );
    return new ExtensionError("unavailable", `${capability} was not accepted by the session`);
  };

  const readCurrent = (call: CapabilityCallContext, sessionId: string) =>
    deps.reads.readInteractions(call, sessionId);

  return {
    assertScope,
    assertFullAccess,
    async resolveInteraction(call, input) {
      const details: SessionAuditDetails = {};
      return deps.sessions.run(
        call,
        RESOLVE,
        async () => {
          const { target, event }: SessionInteractionsRead = await readCurrent(
            call,
            input.sessionId,
          );
          const interaction = event.interactions.find(
            (entry) => entry.interactionId === input.interactionId,
          );
          if (!interaction) {
            // Already answered by the host or another client, revoked, or the session has ended: no command is sent (section 17.12 'first come first served').
            deps.logger.info(
              undefined,
              `${RESOLVE} stale plugin=${call.pluginId} session=${input.sessionId}`,
            );
            return { status: "stale" as const };
          }
          details.interactionKind = interaction.kind as "permission" | "userInput";
          if (interaction.payload.kind === "permission") {
            const optionId = input.answer.optionId;
            const known =
              optionId !== undefined &&
              (interaction.payload.options.some((option) => option.optionId === optionId) ||
                interaction.payload.fullAccessOption?.optionId === optionId);
            if (!known)
              throw new ExtensionError(
                "invalid-input",
                "answer.optionId must be one of the interaction's options",
              );
            if (optionId === PERMISSION_FULL_ACCESS_OPTION_ID) assertFullAccess(call.pluginId);
          }
          details.choice = choiceOf(interaction, input.answer);
          const ack = await agentOf().sendConversationCommandV4(
            withTrustedSparkAgentV4Connection(
              {
                workspacePath: target.workspacePath,
                ...(target.workspaceIdentity
                  ? { workspaceIdentity: target.workspaceIdentity }
                  : {}),
                envelope: createHostCommandEnvelope({
                  type: "resolveInteraction",
                  payload: { interactionId: input.interactionId, answer: input.answer },
                  sessionId: target.sessionId,
                  // Retrying with the same requestId is the same command (the CLI idempotency table is keyed by commandId).
                  commandId: `extension-${createHash("sha256")
                    .update(JSON.stringify([call.pluginId, input.requestId]))
                    .digest("hex")}`,
                  clientId: `extension:${call.pluginId}`,
                }),
              },
              {
                connectionId: `extension-host:${call.gen}:${call.pluginId}`,
                clientMode: "web-remote-replayable",
              },
            ),
          );
          try {
            assertV4CommandAckOk("resolveInteraction", ack, RESOLVE);
          } catch {
            throw rejected(RESOLVE, ack);
          }
          deps.logger.info(
            undefined,
            `${RESOLVE} accepted plugin=${call.pluginId} session=${input.sessionId} kind=${interaction.kind} choice=${details.choice ?? "none"}`,
          );
          return { status: "accepted" as const };
        },
        input,
        details,
      );
    },
    async setPermissionMode(call, input) {
      const details: SessionAuditDetails = { mode: input.mode };
      return deps.sessions.run(
        call,
        SET_MODE,
        async () => {
          if (input.mode === EXTENSION_FULL_ACCESS_MODE) assertFullAccess(call.pluginId);
          const { target, event } = await readCurrent(call, input.sessionId);
          if (event.mode === input.mode) return { status: "unchanged" as const };
          const agent = agentOf();
          try {
            // switchCollaborationMode is a CAS command: as with the host, converge using the latest revision in the stale receipt.
            await sendHostCasCommandV4({
              send: (envelope) =>
                agent.sendConversationCommandV4(
                  withTrustedSparkAgentV4Connection(
                    {
                      workspacePath: target.workspacePath,
                      ...(target.workspaceIdentity
                        ? { workspaceIdentity: target.workspaceIdentity }
                        : {}),
                      envelope,
                    },
                    {
                      connectionId: `extension-host:${call.gen}:${call.pluginId}`,
                      clientMode: "web-remote-replayable",
                    },
                  ),
                ),
              type: "switchCollaborationMode",
              payload: { mode: input.mode },
              sessionId: target.sessionId,
              contextMessage: SET_MODE,
              clientId: `extension:${call.pluginId}`,
            });
          } catch (error) {
            // The CLI rejects (the receipt carries an ack): only the status and reasonCode are logged; other failures are mapped by type by the session backend.
            const ack = (error as { ack?: CommandAck } | null)?.ack;
            if (ack) throw rejected(SET_MODE, ack);
            throw error;
          }
          deps.logger.info(
            undefined,
            `${SET_MODE} accepted plugin=${call.pluginId} session=${input.sessionId} mode=${input.mode}`,
          );
          return { status: "accepted" as const };
        },
        input,
        details,
      );
    },
  };
}
