import { useEffect, useMemo, useRef, useState } from "react";
import { isRemoteWorkspaceIdentity } from "@spark/shared";
import {
  MENTION_ITEMS_ERROR_CODES,
  slotScopeKey,
  type MentionItemsResult,
} from "@spark/shared/extension-host";
import { logger } from "@/logger.js";
import {
  composerCommandScope,
  selectComposerMentionEntries,
} from "@/extension-slots/domain/slotSelectors.js";
import {
  useExtensionSlotsState,
  useExtensionsService,
} from "@/extension-slots/adapters/useExtensionSlots.js";
import type { ComposerMentionGroup, ComposerMentionSlotProps } from "@/extension-slots/contract.js";

/** The latest query each entry issued. Key = scope + query. */
interface IssuedQuery {
  key: string;
  seq: number;
}

/**
 * The groups of composer.mention (docs/plugins/extension-host.md §16.6): one group per entry, with candidates provided by
 * IExtensionsService.provideMentionItems (command goes through extension commands, tool goes through the CLI).
 *
 * Timing (no cancellation by design):
 * - When the scope or query changes, that entry issues one new query (seq + 1), recorded as the "latest".
 * - When a result returns it is adopted only if its seq is still the latest; an earlier result arriving late is discarded.
 * - While a new query is in flight, the previously adopted candidates keep showing; before any result there is, a loading state shows.
 * - Closing the panel does not clear results, and the same key is not resent. Reason: a tool's first call pops an approval in the session, the approval card replaces the input box,
 *   the editor loses focus, and the `@` panel closes with it; if reopening resent the query, after a rejection or "allow once" every open would pop the approval again,
 *   and the result would never be seen. Cost: typing exactly the same query again shows the previous result, and typing one more character requeries.
 */
export function useComposerMentionSlot({
  workspacePath,
  workspaceIdentity,
  sessionId,
  query,
  enabled,
}: ComposerMentionSlotProps): ComposerMentionGroup[] {
  const service = useExtensionsService();
  const { table, snapshot, status } = useExtensionSlotsState(service, (state) => ({
    table: state.table,
    snapshot: state.snapshot,
    status: state.status,
  }));
  const workspace = useMemo(
    () => ({ workspacePath, ...(workspaceIdentity ? { workspaceIdentity } : {}) }),
    [workspacePath, workspaceIdentity],
  );
  const entries = useMemo(
    () => selectComposerMentionEntries({ table, snapshot, status }, { workspace, sessionId }),
    [table, snapshot, status, workspace, sessionId],
  );
  // A tool entry is called on the session's MCP connection: it needs a session (a draft uses the warmed-up session), and only for a local workspace
  // (the extension facade is in the local Host, and a remote workspace's session is not in the local CLI).
  const toolAvailable = Boolean(sessionId) && !isRemoteWorkspaceIdentity(workspaceIdentity ?? "");
  const scope = useMemo(() => composerCommandScope(workspace, sessionId), [workspace, sessionId]);
  // entries is replaced by a new array with every snapshot (dynamic value increments); the query looks only at the stable list of entry ids, to avoid repeated requeries during streaming.
  const queryableIds = entries
    .filter((entry) => !entry.hostStopped && (entry.target.kind === "command" || toolAvailable))
    .map((entry) => entry.itemId)
    .join("\n");
  const [results, setResults] = useState<ReadonlyMap<string, MentionItemsResult>>(() => new Map());
  const issuedRef = useRef(new Map<string, IssuedQuery>());
  const seqRef = useRef(0);

  useEffect(() => {
    if (!service || !enabled || !queryableIds) return;
    const key = `${slotScopeKey(scope)}\n${query}`;
    for (const entry of queryableIds.split("\n")) {
      if (issuedRef.current.get(entry)?.key === key) continue;
      seqRef.current += 1;
      const seq = seqRef.current;
      issuedRef.current.set(entry, { key, seq });
      void service
        .provideMentionItems({ entry, query, scope, seq })
        .catch((error: unknown): MentionItemsResult => {
          logger.lifecycle.warn("[extension-slots] mention items failed", {
            entry,
            message: error instanceof Error ? error.message : String(error),
          });
          return { seq, status: "error", code: MENTION_ITEMS_ERROR_CODES.internal };
        })
        .then((result) => {
          if (issuedRef.current.get(entry)?.seq !== seq) {
            logger.debug("[extension-slots] stale mention result dropped", { entry, seq });
            return;
          }
          setResults((current) => new Map(current).set(entry, result));
        });
    }
  }, [enabled, query, queryableIds, scope, service]);

  return useMemo(() => {
    if (!enabled) return [];
    return entries.flatMap((entry): ComposerMentionGroup[] => {
      const base = {
        itemId: entry.itemId,
        pluginId: entry.pluginId,
        pluginName: entry.pluginName,
        title: entry.title,
      };
      if (entry.hostStopped) return [{ ...base, state: "stopped", items: [] }];
      if (entry.target.kind === "tool" && !toolAvailable) return [];
      const result = results.get(entry.itemId);
      if (!result) return [{ ...base, state: "loading", items: [] }];
      if (result.status === "unsupported") return [];
      if (result.status === "error") {
        return [{ ...base, state: "error", items: [], errorCode: result.code }];
      }
      return result.items.length > 0 ? [{ ...base, state: "ready", items: result.items }] : [];
    });
  }, [enabled, entries, results, toolAvailable]);
}
