import type { ProjectSidebarView } from "@/project-sidebar/contract.js";
import { getSafeLocalStorage } from "@/lib/browserEnvironment.js";
export function readProjectSidebarView(
  storage: Pick<Storage, "getItem"> | null = getSafeLocalStorage(),
): ProjectSidebarView {
  const read = (key: string): Record<string, unknown> => {
    try {
      return JSON.parse(storage?.getItem(key) ?? "null") ?? {};
    } catch {
      return {};
    }
  };
  const current = read("spark-project-sidebar-preferences").view;
  if (
    current === "projects" ||
    current === "grouped" ||
    current === "timeline" ||
    current === "unread"
  )
    return current;
  // Reason: the refactor changed the preference key; ignoring the old organizeBy would send users who had chosen grouping back to projects after upgrading.
  // Migrate only when there is no valid new selection, and never overwrite the user's new selection on later restarts.
  const legacy = read("spark-sidebar-task-preferences").organizeBy;
  return legacy === "grouped" ? "grouped" : legacy === "chronological" ? "timeline" : "projects";
}
