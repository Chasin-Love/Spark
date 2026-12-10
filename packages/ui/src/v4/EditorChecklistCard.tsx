// Idea 3 (v123): the pinned editor checklist card shown above the input box after a
// plan is approved. Manual ticks only in v1; dismissable; per-session state in
// localStorage keyed by session id and plan hash (a newly approved plan resets it).

import { memo, useEffect, useMemo, useState } from "react";

import {
  findLatestApprovedPlan,
  hashPlanMarkdown,
  loadEditorChecklistState,
  saveEditorChecklistState,
  type EditorChecklistToolCall,
} from "@/v4/editorChecklist.js";

export const EditorChecklistCard = memo(function EditorChecklistCard({
  sessionId,
  toolCalls,
}: {
  sessionId: string;
  toolCalls: readonly EditorChecklistToolCall[];
}) {
  const approved = useMemo(() => findLatestApprovedPlan(toolCalls), [toolCalls]);
  const planHash = useMemo(
    () => (approved ? hashPlanMarkdown(approved.markdown) : ""),
    [approved],
  );
  const [state, setState] = useState(() =>
    approved
      ? loadEditorChecklistState(sessionId, planHash, approved.items.length)
      : { planHash: "", ticks: [] as boolean[], dismissed: true },
  );

  useEffect(() => {
    if (!approved) return;
    setState(loadEditorChecklistState(sessionId, planHash, approved.items.length));
  }, [approved, sessionId, planHash]);

  if (!approved || state.dismissed) return null;

  const done = state.ticks.filter(Boolean).length;
  const update = (next: typeof state) => {
    setState(next);
    saveEditorChecklistState(sessionId, next);
  };

  return (
    <div
      role="region"
      aria-label="Editor checklist"
      data-testid="v4-editor-checklist"
      className="w-full min-w-0 rounded-xl border border-border bg-surface px-4 py-2 text-ui-sm text-foreground-subtle"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-foreground">
          Editor checklist ({done}/{approved.items.length})
        </span>
        <button
          type="button"
          aria-label="Dismiss editor checklist"
          data-testid="v4-editor-checklist-dismiss"
          className="rounded px-1 text-foreground-subtle hover:text-foreground"
          onClick={() => update({ ...state, dismissed: true })}
        >
          ×
        </button>
      </div>
      <ul className="mt-1 flex flex-col gap-1">
        {approved.items.map((item, index) => (
          <li key={`${planHash}-${index}`} className="flex items-start gap-2">
            <input
              type="checkbox"
              data-testid={`v4-editor-checklist-item-${index}`}
              checked={state.ticks[index] === true}
              onChange={() =>
                update({
                  ...state,
                  ticks: state.ticks.map((tick, tickIndex) =>
                    tickIndex === index ? !tick : tick,
                  ),
                })
              }
              className="mt-0.5 shrink-0"
            />
            <span className={state.ticks[index] === true ? "line-through opacity-60" : undefined}>
              {item}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
});
