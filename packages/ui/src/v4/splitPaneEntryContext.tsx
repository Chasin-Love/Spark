// The availability switch for dragging sidebar session items (drag onto a project to move a task). Not enabled on phones and /remote web-remote.
// Since 2026-10-16 the entries "open in split / drag to the chat area to split" have been taken offline, and only the drag gate is kept here;
// use context rather than layer-by-layer props: the session item drag source is shared by several sidebar Sections, and the judgment source converges in one place in WorkspaceShellLayout.
import { createContext, useContext, useMemo, type ReactNode } from "react";

import type { WorkbenchSessionTarget } from "@/v4/workbenchSessionPlacement.js";

interface V4SplitPaneEntryContextValue {
  readonly enabled: boolean;
  /** v39: "Open beside" on a chat; opens it in a second pane to the right of the focused one. */
  readonly openBeside?: (target: WorkbenchSessionTarget) => void;
}

const V4SplitPaneEntryContext = createContext<V4SplitPaneEntryContextValue>({ enabled: false });

export function V4SplitPaneEntryProvider({
  enabled,
  openBeside,
  children,
}: {
  enabled: boolean;
  openBeside?: (target: WorkbenchSessionTarget) => void;
  children: ReactNode;
}) {
  const value = useMemo<V4SplitPaneEntryContextValue>(() => ({ enabled, openBeside }), [enabled, openBeside]);
  return (
    <V4SplitPaneEntryContext.Provider value={value}>{children}</V4SplitPaneEntryContext.Provider>
  );
}

export function useV4SplitPaneEntry(): V4SplitPaneEntryContextValue {
  return useContext(V4SplitPaneEntryContext);
}
