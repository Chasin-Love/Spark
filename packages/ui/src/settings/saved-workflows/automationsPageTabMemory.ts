// Memory of the top-level tab of the Automations page: kept in sessionStorage,
// following the last-section precedent of settingsNavigation.ts - when switching back from a detail page / conversation it is still on "Workflows".
// After the hub was upgraded to a cross-project view, the page no longer depends on the active project: use a single app-level key, and no longer bucket by workspaceKey;
// it does not enter Zustand and is not broadcast across windows.
import type { AutomationsPageTab } from "@/settings/saved-workflows/AutomationsPageTitleSwitch.js";

const STORAGE_KEY = "spark-automations-page-tab";

function storage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export function readAutomationsPageTab(): AutomationsPageTab {
  try {
    const value = storage()?.getItem(STORAGE_KEY);
    return value === "workflow" ? "workflow" : "automation";
  } catch {
    return "automation";
  }
}

export function writeAutomationsPageTab(tab: AutomationsPageTab): void {
  try {
    storage()?.setItem(STORAGE_KEY, tab);
  } catch {
    // If sessionStorage is unavailable (private mode / quota) it is not remembered; the next open returns to the default tab, with no effect on function.
  }
}
