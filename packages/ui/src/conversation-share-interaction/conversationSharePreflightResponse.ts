import type {
  ConversationSharePreflightResult,
  ConversationShareTurnPreflightResult,
} from "@/conversation-share-interaction/contract.js";
import type { ConversationRow } from "@spark/shared/zcode-protocol-v4";
import { logger } from "@/logger.js";
import {
  getConversationShareErrorDetails,
  resolveConversationShareFallbackIssueCode,
} from "@/lib/conversationShareError.js";
import {
  buildConversationSharePreflightCacheEntries,
  conversationShareTurnFingerprint,
} from "@/conversation-share-interaction/conversationSharePreflightCache.js";

type PreflightMeta = Pick<
  ConversationSharePreflightResult,
  "revision" | "logEpoch" | "capabilitiesFingerprint" | "supportedArtifactTypes" | "ttlOptions"
>;

/** The response is committed only to the cache held by SessionPane; the request generation is still constrained jointly by the scheduler and isCurrent. */
export function createConversationSharePreflightResponseHandlers({
  sessionId,
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  missingProductTurnIds,
  requestRows,
  selectedShareTurnFingerprints,
  sharePreflightCacheRef,
  sharePreflightMetaRef,
  sharePreflightCacheKey,
  isCurrent,
  onUpdated,
}: {
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
  missingProductTurnIds: readonly string[];
  requestRows: readonly ConversationRow[];
  selectedShareTurnFingerprints: ReadonlyMap<string, string>;
  sharePreflightCacheRef: {
    current: Map<string, ConversationShareTurnPreflightResult>;
  };
  sharePreflightMetaRef: { current: PreflightMeta };
  sharePreflightCacheKey: (productTurnId: string) => string;
  isCurrent: () => boolean;
  onUpdated: () => void;
}): {
  onResolved: (result: ConversationSharePreflightResult) => void;
  onRejected: (error: unknown) => void;
  onError: (error: unknown) => void;
} {
  return {
    onResolved: (result) => {
      if (!isCurrent()) return;
      // Root cause of the bug: in dev the host process does not restart with a services rebuild, and an old host returns results with no
      // turnResults, so a direct .map would throw and be reported by the downstream catch as "server preflight failed".
      // The degradation logic for splitting entries is consolidated in a helper; see conversationSharePreflightCache.
      const resultTurnFingerprints = new Map(
        missingProductTurnIds.map((productTurnId) => [
          productTurnId,
          conversationShareTurnFingerprint(requestRows, productTurnId, workspacePath, {
            workspaceKey: workspaceIdentity?.trim() || workspacePath,
            remoteSessionId: remoteSessionId ?? "",
            sessionId,
            revision: result.revision,
            logEpoch: result.logEpoch,
            capabilitiesFingerprint: result.capabilitiesFingerprint,
          }),
        ]),
      );
      const entries = buildConversationSharePreflightCacheEntries(
        result,
        missingProductTurnIds,
        resultTurnFingerprints,
      );
      // When entry building fails keep the old meta info, otherwise the error terminal state's fingerprint would immediately become invalid.
      sharePreflightMetaRef.current = {
        revision: result.revision,
        logEpoch: result.logEpoch,
        capabilitiesFingerprint: result.capabilitiesFingerprint,
        supportedArtifactTypes: result.supportedArtifactTypes,
        ...(result.ttlOptions ? { ttlOptions: result.ttlOptions } : {}),
      };
      for (const entry of entries) {
        sharePreflightCacheRef.current.set(sharePreflightCacheKey(entry.productTurnId), entry);
      }
      onUpdated();
    },
    onRejected: (error: unknown) => {
      // Only real RPC / server failures come here; renderer-layer exceptions in the success callback are caught by the final catch,
      // each logging a diagnostic. When issues is missing, fall back to unknown and allow re-checking.
      const details = getConversationShareErrorDetails(error);
      logger.warn("[v4-share] Conversation share pre-check failed", {
        sessionId,
        turnCount: missingProductTurnIds.length,
        name: details.name,
        kind: details.kind,
        reasonCode: details.reasonCode,
        issueCount: details.issueCount ?? 0,
        message: error instanceof Error ? error.message : String(error),
      });
      if (!isCurrent()) return;
      const issues =
        details.issues && details.issues.length > 0
          ? details.issues
          : [
              {
                code: resolveConversationShareFallbackIssueCode(details),
                scope: "transport" as const,
              },
            ];
      for (const productTurnId of missingProductTurnIds) {
        sharePreflightCacheRef.current.set(sharePreflightCacheKey(productTurnId), {
          productTurnId,
          turnFingerprint: selectedShareTurnFingerprints.get(productTurnId),
          blockingIssues: issues,
          skippableWarnings: [],
          deferredIssues: [],
        });
      }
      onUpdated();
    },
    onError: (error: unknown) => {
      if (!isCurrent()) return;
      // A processing exception must also end checking; keep the current fingerprint, so the existing issue entry offers a retry.
      for (const productTurnId of missingProductTurnIds) {
        sharePreflightCacheRef.current.set(sharePreflightCacheKey(productTurnId), {
          productTurnId,
          turnFingerprint: selectedShareTurnFingerprints.get(productTurnId),
          blockingIssues: [{ code: "unknown", scope: "transport" }],
          skippableWarnings: [],
          deferredIssues: [],
        });
      }
      onUpdated();
      logger.error("[v4-share] Error while handling the conversation share pre-check result", {
        sessionId,
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
    },
  };
}
