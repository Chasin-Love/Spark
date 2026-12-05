import { useEffect } from "react";
import { useExtensionsService } from "@/extension-slots/adapters/useExtensionSlots.js";
import { getWorkbenchReporter } from "@/extension-slots/app/workbenchReporter.js";
import type { WorkbenchPaneReport } from "@/extension-slots/contract.js";

/**
 * The conversation pane registers its own screen session (docs/plugins/extension-host.md §3.4, §9): updates when the session, draft, focus or the model
 * selected for the draft changes, and unregisters on unmount. Passing null means this pane does not report (read-only observation views, remote workspaces, etc.).
 * Does nothing when there is no extension facade (Web, mobile remote control).
 */
export function useExtensionWorkbenchPane(entry: WorkbenchPaneReport | null): void {
  const service = useExtensionsService();
  // Use the serialized value as the dependency: a new object with the same content does not trigger re-registration.
  const serialized = entry ? JSON.stringify(entry) : null;
  useEffect(() => {
    if (!service || !serialized) return;
    const parsed = JSON.parse(serialized) as WorkbenchPaneReport;
    const key = JSON.stringify([
      parsed.workspaceIdentity?.trim() || parsed.workspacePath,
      parsed.paneId,
    ]);
    return getWorkbenchReporter(service).set(key, parsed);
  }, [service, serialized]);
}
