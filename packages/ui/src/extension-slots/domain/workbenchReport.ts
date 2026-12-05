import {
  WORKBENCH_REPORT_MAX_SESSIONS,
  type WorkbenchReport,
  type WorkbenchReportSession,
} from "@spark/shared/extension-host";
import type { WorkbenchPaneReport } from "@/extension-slots/contract.js";

// Pure function: merges the reports of all panes into one screen session report (docs/plugins/extension-host.md §3.4).

/** A session that appears in several panes is reported once; focused if any pane has focus. Panes with no effective session are not reported. */
export function buildWorkbenchReport(panes: Iterable<WorkbenchPaneReport>): WorkbenchReport {
  const bySession = new Map<string, WorkbenchReportSession>();
  for (const pane of panes) {
    if (!pane.sessionId) continue;
    const existing = bySession.get(pane.sessionId);
    if (existing) {
      existing.focused ||= pane.focused;
      continue;
    }
    bySession.set(pane.sessionId, {
      sessionId: pane.sessionId,
      workspace: {
        workspacePath: pane.workspacePath,
        ...(pane.workspaceIdentity ? { workspaceIdentity: pane.workspaceIdentity } : {}),
      },
      isDraft: pane.isDraft,
      focused: pane.focused,
      ...(pane.isDraft && pane.draftModel ? { draftModel: pane.draftModel } : {}),
    });
  }
  // Stable order: when the report content does not change, the serialized result does not change either, and the receiver uses this to deduplicate.
  const sessions = [...bySession.values()].sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  return { sessions: sessions.slice(0, WORKBENCH_REPORT_MAX_SESSIONS) };
}
