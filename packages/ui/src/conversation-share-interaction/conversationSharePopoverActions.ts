import type {
  ConversationShareSelectionState,
  ConversationShareSelectionDraft,
  ConversationShareDockState,
} from "@/store/conversationShareSelectionStore.js";

/** The scope transaction commands of the same store; holds only the temporary UI ticks and produces no second copy of confirmed share state. */
export function createConversationSharePopoverActions(
  set: (
    updater: (
      state: ConversationShareSelectionState,
    ) => Partial<ConversationShareSelectionState> | ConversationShareSelectionState,
  ) => void,
  getConversationShareDraft: (
    state: ConversationShareSelectionState,
    taskId: string,
  ) => ConversationShareSelectionDraft,
  getConversationShareDockState: (
    state: ConversationShareSelectionState,
    taskId: string,
  ) => ConversationShareDockState,
  defaultDockState: ConversationShareDockState,
): Pick<
  ConversationShareSelectionState,
  | "deselectProductTurn"
  | "openShare"
  | "closeShare"
  | "beginSelectionEdit"
  | "togglePendingRow"
  | "setAllPendingRowsSelected"
  | "confirmSelectionEdit"
  | "cancelSelectionEdit"
> {
  return {
    /**
     * Deselect a whole turn by product turn identity.
     *
     * Root cause of the bug: the old implementation had the UI index its own per-query list with the service's turnOrdinal,
     * and the two numbering schemes inevitably misalign in sessions containing system-context turns or multi-steer queries; moreover toggleRow only
     * excludes one row, and the other queries of the same turn stay in the selection, so the blocking turn was never removed.
     * The semantics of "cancel this turn" is the whole turn, so all rows are excluded at once by productTurnId, idempotently.
     */
    deselectProductTurn: (taskId, productTurnId) =>
      set((state) => {
        const current = getConversationShareDraft(state, taskId);
        if (!current.open || !productTurnId || state.dockStates[taskId]?.publishing) return state;
        // Issue details and the list share the same scope transaction: when editing only pending changes, and cancel must not leak into confirmed.
        const editing = current.pendingExcludedRowIds != null;
        const excluded = new Set(current.pendingExcludedRowIds ?? current.excludedRowIds);
        let changed = false;
        for (const rowId of current.availableRowIds) {
          if (current.productTurnIdByRowId[rowId] !== productTurnId || excluded.has(rowId)) {
            continue;
          }
          excluded.add(rowId);
          changed = true;
        }
        if (!changed) return state;
        return {
          drafts: {
            ...state.drafts,
            [taskId]: {
              ...current,
              [editing ? "pendingExcludedRowIds" : "excludedRowIds"]: [...excluded].sort(
                (left, right) => left - right,
              ),
            },
          },
          ...(!editing
            ? {
                dockStates: {
                  ...state.dockStates,
                  [taskId]: {
                    ...getConversationShareDockState(state, taskId),
                    disclosureAccepted: false,
                    error: null,
                  },
                },
              }
            : {}),
        };
      }),
    openShare: (taskId) =>
      set((state) => {
        const current = getConversationShareDraft(state, taskId);
        const dock = getConversationShareDockState(state, taskId);
        if (dock.publishing || current.open) return state;
        // A success result belongs only to this open; a new round must clear the attempt, to avoid reusing an old publish request.
        const restart = Boolean(dock.publishedShareUrl);
        return {
          drafts: {
            ...state.drafts,
            [taskId]: {
              ...current,
              ...(restart ? { excludedRowIds: [] } : {}),
              open: true,
              pendingExcludedRowIds: null,
            },
          },
          ...(restart
            ? {
                dockStates: {
                  ...state.dockStates,
                  [taskId]: { ...defaultDockState, title: dock.title },
                },
              }
            : {}),
        };
      }),
    closeShare: (taskId) =>
      set((state) => {
        if (state.dockStates[taskId]?.publishing) return state;
        return {
          drafts: {
            ...state.drafts,
            [taskId]: {
              ...getConversationShareDraft(state, taskId),
              open: false,
              pendingExcludedRowIds: null,
            },
          },
        };
      }),
    beginSelectionEdit: (taskId) =>
      set((state) => {
        const current = getConversationShareDraft(state, taskId);
        if (
          !current.open ||
          state.dockStates[taskId]?.publishing ||
          state.dockStates[taskId]?.publishedShareUrl ||
          current.pendingExcludedRowIds != null
        )
          return state;
        return {
          drafts: {
            ...state.drafts,
            [taskId]: {
              ...current,
              pendingExcludedRowIds: [...current.excludedRowIds],
            },
          },
        };
      }),
    togglePendingRow: (taskId, rowId) =>
      set((state) => {
        const current = getConversationShareDraft(state, taskId);
        if (
          current.pendingExcludedRowIds == null ||
          !current.availableRowIds.includes(rowId) ||
          state.dockStates[taskId]?.publishing
        )
          return state;
        // The catalog displays by query while publishing is by product turn; entries of the same turn must be selected together, so the summary and the actual publish scope do not disagree.
        const turnId = current.productTurnIdByRowId[rowId];
        const ids = turnId
          ? current.availableRowIds.filter((id) => current.productTurnIdByRowId[id] === turnId)
          : [rowId];
        const excluded = new Set(current.pendingExcludedRowIds);
        const remove = !excluded.has(rowId);
        for (const id of ids) {
          if (remove) excluded.add(id);
          else excluded.delete(id);
        }
        return {
          drafts: {
            ...state.drafts,
            [taskId]: {
              ...current,
              pendingExcludedRowIds: [...excluded].sort((a, b) => a - b),
            },
          },
        };
      }),
    setAllPendingRowsSelected: (taskId, selected) =>
      set((state) => {
        // One product turn can correspond to several queries, and bulk assignment avoids a row-by-row toggle flipping the same turn back and forth.
        const current = getConversationShareDraft(state, taskId);
        if (current.pendingExcludedRowIds == null || state.dockStates[taskId]?.publishing)
          return state;
        return {
          drafts: {
            ...state.drafts,
            [taskId]: {
              ...current,
              pendingExcludedRowIds: selected ? [] : [...current.availableRowIds],
            },
          },
        };
      }),
    cancelSelectionEdit: (taskId) =>
      set((state) => {
        if (state.dockStates[taskId]?.publishing) return state;
        return {
          drafts: {
            ...state.drafts,
            [taskId]: {
              ...getConversationShareDraft(state, taskId),
              pendingExcludedRowIds: null,
            },
          },
        };
      }),
    confirmSelectionEdit: (taskId) =>
      set((state) => {
        const current = getConversationShareDraft(state, taskId);
        if (current.pendingExcludedRowIds == null || state.dockStates[taskId]?.publishing)
          return state;
        const excluded = current.pendingExcludedRowIds.filter((id) =>
          current.availableRowIds.includes(id),
        );
        if (current.availableRowIds.every((id) => excluded.includes(id))) return state;
        const changed =
          excluded.length !== current.excludedRowIds.length ||
          excluded.some((id) => !current.excludedRowIds.includes(id));
        return {
          drafts: {
            ...state.drafts,
            [taskId]: {
              ...current,
              excludedRowIds: excluded,
              pendingExcludedRowIds: null,
            },
          },
          ...(changed
            ? {
                dockStates: {
                  ...state.dockStates,
                  [taskId]: {
                    ...getConversationShareDockState(state, taskId),
                    disclosureAccepted: false,
                    error: null,
                  },
                },
              }
            : {}),
        };
      }),
  };
}
