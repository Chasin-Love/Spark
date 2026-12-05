// The availability switch for dragging sidebar session items (drag onto a project to move a task). Not enabled on phones and /remote web-remote.
// Since 2026-10-16 the entries "open in split / drag to the chat area to split" have been taken offline, and only the drag gate is kept here;
// use context rather than layer-by-layer props: the session item drag source is shared by several sidebar Sections, and the judgment source converges in one place in WorkspaceShellLayout.
import { createContext, useContext, useMemo, type ReactNode } from "react";

interface V4SplitPaneEntryContextValue {
  readonly enabled: boolean;
}

const V4SplitPaneEntryContext = createContext<V4SplitPaneEntryContextValue>({ enabled: false });

export function V4SplitPaneEntryProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: ReactNode;
}) {
  const value = useMemo<V4SplitPaneEntryContextValue>(() => ({ enabled }), [enabled]);
  return (
    <V4SplitPaneEntryContext.Provider value={value}>{children}</V4SplitPaneEntryContext.Provider>
  );
}

export function useV4SplitPaneEntry(): V4SplitPaneEntryContextValue {
  return useContext(V4SplitPaneEntryContext);
}
