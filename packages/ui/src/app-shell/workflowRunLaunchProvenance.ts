import type { ConversationRow, WorkflowLaunchMeta } from "@spark/shared/zcode-protocol-v4";

/**
 * The provenance of a direct launch: scope, description, arguments and
 * the "launched by you from the workflow hub" moment. Only hub-launched runs have it - it hangs on the launch turn's turnHeader / userInput row's
 * `workflowLaunch` metadata (same toolCallId); a run initiated via the tool path cannot find this copy in the row window, returns
 * undefined, and the side pane simply lacks this section. turnHeader wins (the live projection is authoritative, `startedAt` is the launch moment), falling back to the same
 * copy on the user-visible row (cold-restore hydration is also written onto the userInput row).
 */
interface WorkflowLaunchProvenance {
  meta: WorkflowLaunchMeta;
  startedAt?: number;
}

export function resolveWorkflowLaunchProvenance(
  rows: readonly ConversationRow[] | undefined,
  toolCallId: string,
): WorkflowLaunchProvenance | undefined {
  let fallback: WorkflowLaunchProvenance | undefined;
  for (const row of rows ?? []) {
    if (row.kind === "turnHeader" && row.workflowLaunch?.toolCallId === toolCallId) {
      return { meta: row.workflowLaunch, startedAt: row.startedAt };
    }
    if (
      fallback === undefined &&
      row.kind === "userInput" &&
      row.workflowLaunch?.toolCallId === toolCallId
    ) {
      fallback = { meta: row.workflowLaunch, startedAt: row.createdAt };
    }
  }
  return fallback;
}
