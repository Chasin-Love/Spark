import type {
  ConversationShareFailureIssue,
  ConversationSharePreflightResult,
  ConversationShareTurnPreflightResult,
} from "@/conversation-share-interaction/contract.js";
import { extractConversationPreviewFileReferences } from "@spark/shared";
import type { ConversationRow } from "@spark/shared/forge-protocol-v4";

function hashString(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export interface ConversationShareTurnFingerprintContext {
  capabilitiesFingerprint?: string;
  logEpoch?: string;
  productTurnId?: string;
  remoteSessionId?: string;
  revision?: number;
  sessionId?: string;
  workspaceKey?: string;
}

export function conversationShareTurnFingerprint(
  rows: readonly ConversationRow[],
  productTurnId: string,
  workspacePath = "",
  context: ConversationShareTurnFingerprintContext = {},
): string {
  const turnRows = rows.filter((row) => row.productTurnId === productTurnId);
  const assistantText = turnRows
    .filter((row): row is Extract<ConversationRow, { kind: "assistantText" }> => {
      return row.kind === "assistantText";
    })
    .map((row) => row.text)
    .join("\n\n");
  const candidateFingerprint = extractConversationPreviewFileReferences(
    assistantText,
    workspacePath,
  ).map((candidate) => ({
    kind: candidate.kind,
    path: candidate.path,
    start: candidate.start,
    end: candidate.end,
  }));
  const signature = turnRows.map((row) => ({
    rowId: row.rowId,
    kind: row.kind,
    state: "state" in row ? row.state : undefined,
    status: "status" in row ? row.status : undefined,
    text: "text" in row ? row.text : undefined,
    fileChanges: row.kind === "turnHeader" ? row.fileChanges : undefined,
    display: row.kind === "toolCall" ? row.display : undefined,
    attachments:
      row.kind === "userInput"
        ? row.attachments?.map((attachment) => ({
            ref: attachment.ref,
            fileName: attachment.fileName,
            mime: attachment.mime,
            bytes: attachment.bytes,
          }))
        : undefined,
  }));
  return hashString(
    JSON.stringify({
      scope: {
        workspaceKey: context.workspaceKey ?? workspacePath,
        remoteSessionId: context.remoteSessionId ?? "",
        sessionId: context.sessionId ?? "",
      },
      productTurnId: context.productTurnId ?? productTurnId,
      revision: context.revision,
      logEpoch: context.logEpoch,
      capabilitiesFingerprint: context.capabilitiesFingerprint,
      rows: signature,
      previewCandidates: candidateFingerprint,
    }),
  );
}

export function conversationSharePreflightCacheKey(
  scopeKey: string,
  productTurnId: string,
): string {
  return `${scopeKey}\u0000${productTurnId}`;
}

/**
 * When aggregating the preflight results of several turns, remove the same global error that cannot be located to a specific turn/file.
 * Turn- or file-level issues keep their own locating fields, so multiple issues the user really needs to handle are not merged away.
 */
export function dedupeConversationShareIssues(
  issues: readonly ConversationShareFailureIssue[],
): ConversationShareFailureIssue[] {
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const hasLocator =
      issue.rowId !== undefined ||
      issue.turnOrdinal !== undefined ||
      issue.artifactDisplayName !== undefined;
    // transport/conversation issues are themselves global state; turn/artifact issues with no locating fields
    // must be kept even when their content is identical, to avoid wrongly merging several pending turns into one.
    if (!hasLocator && issue.scope !== "transport" && issue.scope !== "conversation") {
      return true;
    }
    const key = JSON.stringify({
      code: issue.code,
      scope: issue.scope,
      rowId: issue.rowId,
      turnOrdinal: issue.turnOrdinal,
      artifactDisplayName: issue.artifactDisplayName,
      artifactType: issue.artifactType,
      extension: issue.extension,
      mimeType: issue.mimeType,
      actual: issue.actual,
      limit: issue.limit,
      retryAfterMs: issue.retryAfterMs,
      phase: issue.phase,
      allowedFormats: issue.allowedFormats,
      allowedArtifacts: issue.allowedArtifacts,
      availability: issue.availability,
    });
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Split one preflight result into per-turn cache entries.
 *
 * In dev the host process does not restart with a services rebuild, and an old host returns results with no turnResults,
 * so a direct `.map` by the caller would throw and be reported by the downstream catch as "server preflight failed". Missing fields are degraded here:
 * when a turn's detail cannot be found, fall back to the overall issues - better coarser granularity than calling a successful preflight a failure.
 */
export function buildConversationSharePreflightCacheEntries(
  result: ConversationSharePreflightResult,
  productTurnIds: readonly string[],
  turnFingerprints: ReadonlyMap<string, string>,
): ConversationShareTurnPreflightResult[] {
  const entriesByProductTurnId = new Map(
    (Array.isArray(result.turnResults) ? result.turnResults : []).map((entry) => [
      entry.productTurnId,
      entry,
    ]),
  );
  return productTurnIds.map((productTurnId) => {
    const entry = entriesByProductTurnId.get(productTurnId);
    return {
      ...(entry ?? {
        blockingIssues: result.blockingIssues,
        skippableWarnings: result.skippableWarnings,
        deferredIssues: result.deferredIssues,
      }),
      productTurnId,
      turnFingerprint: turnFingerprints.get(productTurnId),
    };
  });
}

export function getMissingConversationSharePreflightTurnIds(
  scopeKey: string,
  selectedProductTurnIds: readonly string[],
  cache: ReadonlyMap<string, ConversationShareTurnPreflightResult>,
  turnFingerprints?: ReadonlyMap<string, string>,
): string[] {
  return selectedProductTurnIds.filter((productTurnId) => {
    const entry = cache.get(conversationSharePreflightCacheKey(scopeKey, productTurnId));
    return (
      entry === undefined ||
      (turnFingerprints !== undefined &&
        entry.turnFingerprint !== turnFingerprints.get(productTurnId))
    );
  });
}

/**
 * Row count, artifact count, and total size are all constraints on the whole selected group, and must be recomputed after turns are cancelled/added, not carried from one RPC batch's total.
 *
 * Artifacts: the Host no longer writes these two aggregate blockers into the per-turn results, and gives only artifactBudget. Reason for the fix: previously the over-limit total
 * was attached to every turn and cached per turn, and after cancelling a turn without re-preflighting, the old over-limit item kept blocking generation; and with turn-by-turn ticking each batch counted only the newly added turns,
 * so the total never exceeded the limit. Here the files of the currently selected turns are merged by de-dup key (the same preview file referenced across turns counts once).
 * Entries with no artifactBudget (an old Host, or that batch returned early on another blocker) do not take part in the total and can only under-count; publishing still re-checks.
 */
export function aggregateConversationShareBlockingIssues(
  entries: readonly ConversationShareTurnPreflightResult[],
): ConversationShareFailureIssue[] {
  let issues = entries.flatMap((entry) => entry.blockingIssues);
  if (entries.length > 0 && entries.every((entry) => entry.rowBudget)) {
    const actual = entries.reduce((count, entry) => count + entry.rowBudget!.count, 0);
    const limit = Math.min(...entries.map((entry) => entry.rowBudget!.limit));
    issues = [
      ...issues.filter((issue) => issue.code !== "rows_limit"),
      ...(actual > limit
        ? [{ code: "rows_limit" as const, scope: "conversation" as const, actual, limit }]
        : []),
    ];
  }
  const budgets = entries.flatMap((entry) => (entry.artifactBudget ? [entry.artifactBudget] : []));
  if (budgets.length > 0) {
    const items = new Map(
      budgets.flatMap((budget) => budget.items.map((item) => [item.key, item.bytes] as const)),
    );
    const bytes = [...items.values()].reduce((total, value) => total + value, 0);
    const countLimit = Math.min(...budgets.map((budget) => budget.countLimit));
    const bytesLimit = Math.min(...budgets.map((budget) => budget.bytesLimit));
    if (items.size > countLimit) {
      issues.push({
        code: "artifact_count_limit",
        scope: "conversation",
        actual: items.size,
        limit: countLimit,
      });
    }
    if (bytes > bytesLimit) {
      issues.push({
        code: "artifact_total_size_limit",
        scope: "conversation",
        actual: bytes,
        limit: bytesLimit,
      });
    }
  }
  return dedupeConversationShareIssues(issues);
}
