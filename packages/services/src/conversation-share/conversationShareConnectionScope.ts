import { Event as RpcEvent } from "@spark/rpc";
import type { IConversationShareService } from "#src/conversation-share/conversationShare.js";
import type { ISparkAgentService } from "#src/spark-agent/sparkAgent.js";
import {
  readTrustedSparkAgentV4Connection,
  withTrustedSparkAgentV4Connection,
  type SparkAgentV4ConnectionContext,
} from "#src/spark-agent/sparkAgentConnectionScope.js";
import { conversationShareConnectionScopeFactory } from "#src/conversation-share/conversationShareService.js";

type ConversationShareAgentService = Pick<
  ISparkAgentService,
  | "conversationRowsRangeV4"
  | "conversationFileChangesV4"
  | "conversationAttachmentReadV4"
  | "conversationAttachmentStatV4"
>;

type ConnectionScopableConversationShareService = IConversationShareService & {
  [conversationShareConnectionScopeFactory](
    agentService: ConversationShareAgentService,
  ): IConversationShareService;
};

function isConnectionScopableConversationShareService(
  service: IConversationShareService,
): service is ConnectionScopableConversationShareService {
  return (
    conversationShareConnectionScopeFactory in service &&
    typeof service[conversationShareConnectionScopeFactory] === "function"
  );
}

type ConversationShareManagedMethods = Pick<
  IConversationShareService,
  "listManagedShares" | "revokeManagedShare" | "restoreManagedShare" | "deleteManagedShare"
>;

// The management API reads and writes only the shares of the current Host account itself and does not depend on session rows, so all desktop branches pass it through as is.
function managedShareMethods(service: IConversationShareService): ConversationShareManagedMethods {
  return {
    listManagedShares: (input) => service.listManagedShares(input),
    revokeManagedShare: (shareId) => service.revokeManagedShare(shareId),
    restoreManagedShare: (shareId) => service.restoreManagedShare(shareId),
    deleteManagedShare: (shareId) => service.deleteManagedShare(shareId),
  };
}

export function scopeConversationShareServiceForAttachment(
  service: IConversationShareService,
  clientMode: "desktop-continuous" | "web-remote-replayable",
  agentService?: ConversationShareAgentService,
  connection?: SparkAgentV4ConnectionContext,
): IConversationShareService {
  if (clientMode === "desktop-continuous") {
    // R3 Share runs on the Source: carry the Desktop attachment identity along the same trusted transport,
    // without reading the controller's JWT, and without building a separate hello/connection/subscription for Share.
    if (connection?.role === "trusted-host-relay") {
      const forInput = (input: unknown) => {
        const downstream = readTrustedSparkAgentV4Connection(input);
        if (
          !downstream ||
          downstream.clientMode !== "desktop-continuous" ||
          !agentService ||
          !isConnectionScopableConversationShareService(service)
        ) {
          throw Object.assign(new Error("Conversation sharing connection is not trusted"), {
            kind: "connection_unavailable" as const,
          });
        }
        const scopedAgent: ConversationShareAgentService = {
          conversationRowsRangeV4: (params) =>
            agentService.conversationRowsRangeV4(
              withTrustedSparkAgentV4Connection(params, downstream),
            ),
          conversationFileChangesV4: (params) =>
            agentService.conversationFileChangesV4(
              withTrustedSparkAgentV4Connection(params, downstream),
            ),
          conversationAttachmentReadV4: (params) =>
            agentService.conversationAttachmentReadV4(
              withTrustedSparkAgentV4Connection(params, downstream),
            ),
          conversationAttachmentStatV4: (params) =>
            agentService.conversationAttachmentStatV4(
              withTrustedSparkAgentV4Connection(params, downstream),
            ),
        };
        return service[conversationShareConnectionScopeFactory](scopedAgent);
      };
      return {
        getCapabilities: () => service.getCapabilities(),
        preflight: async (input) => forInput(input).preflight(input),
        publish: async (input, operationId) => forInput(input).publish(input, operationId),
        onDynamicPublishProgress: (id) => service.onDynamicPublishProgress(id),
        importShare: async (input, id) => forInput(input).importShare(input, id),
        onDynamicImportProgress: (id) => service.onDynamicImportProgress(id),
        getImportedConversation: (input) => service.getImportedConversation(input),
        getPreview: (code) => service.getPreview(code),
        getContinuation: async (input) => forInput(input).getContinuation(input),
        ...managedShareMethods(service),
      };
    }
    if (!isConnectionScopableConversationShareService(service)) {
      if (!connection) return service;
      return {
        getCapabilities: () => service.getCapabilities(),
        preflight: (input) =>
          service.preflight(withTrustedSparkAgentV4Connection(input, connection)),
        publish: (input, id) =>
          service.publish(withTrustedSparkAgentV4Connection(input, connection), id),
        onDynamicPublishProgress: (id) => service.onDynamicPublishProgress(id),
        importShare: (input, id) =>
          service.importShare(withTrustedSparkAgentV4Connection(input, connection), id),
        onDynamicImportProgress: (id) => service.onDynamicImportProgress(id),
        getImportedConversation: (input) => service.getImportedConversation(input),
        getPreview: (code) => service.getPreview(code),
        getContinuation: (input) =>
          service.getContinuation(withTrustedSparkAgentV4Connection(input, connection)),
        ...managedShareMethods(service),
      };
    }
    if (agentService) return service[conversationShareConnectionScopeFactory](agentService);
    const rejectUnavailable = async (): Promise<never> => {
      throw Object.assign(new Error("Conversation sharing connection is not ready"), {
        kind: "connection_unavailable" as const,
      });
    };
    return {
      getCapabilities: () => service.getCapabilities(),
      preflight: (input) => service.preflight(input),
      publish: rejectUnavailable,
      onDynamicPublishProgress: (operationId) => service.onDynamicPublishProgress(operationId),
      importShare: (input, operationId) => service.importShare(input, operationId),
      onDynamicImportProgress: (operationId) => service.onDynamicImportProgress(operationId),
      getImportedConversation: (input) => service.getImportedConversation(input),
      getPreview: (shareCode) => service.getPreview(shareCode),
      getContinuation: (input) => service.getContinuation(input),
      ...managedShareMethods(service),
    };
  }
  const rejectMobileShare = async (): Promise<never> => {
    throw Object.assign(new Error("Conversation sharing is only available from Desktop"), {
      kind: "feature_disabled" as const,
    });
  };
  return {
    getCapabilities: () => service.getCapabilities(),
    preflight: rejectMobileShare,
    publish: rejectMobileShare,
    onDynamicPublishProgress: () => RpcEvent.None,
    importShare: rejectMobileShare,
    onDynamicImportProgress: () => RpcEvent.None,
    // Phone remote control has no local workspace copy, so simply return null (do not render the read-only block).
    getImportedConversation: async () => null,
    getPreview: (shareCode: string) => service.getPreview(shareCode),
    getContinuation: rejectMobileShare,
    // Share management is provided only in the desktop settings page; phone remote control keeps using Web /share/manage.
    listManagedShares: rejectMobileShare,
    revokeManagedShare: rejectMobileShare,
    restoreManagedShare: rejectMobileShare,
    deleteManagedShare: rejectMobileShare,
  };
}
