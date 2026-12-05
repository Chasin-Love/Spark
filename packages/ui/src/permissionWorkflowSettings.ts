// ============================================================
// The "Adjust settings" of the workflow confirmation window: the PermissionDialog side of it
// ============================================================
// docs/dynamic-workflow/launch.md "Adjusting the settings in the window" and "The options"; for appearance and keyboard
// see docs/dynamic-workflow/presentation.md "The confirmation window".
//
// Split out of PermissionDialog.tsx: that one is the option list shared by all confirmation windows, and here only the extra
// three things of the workflow confirmation window are kept: where changed settings are stored, which options carry them along, and Shift+Tab returning from the option list to the settings control.

import { useCallback, useState } from "react";
import type { SparkPermissionOption } from "@spark/shared";
import type { WorkflowAskSettingsContent } from "@/components/workflow-timeline/workflowAskSettings.js";
import { getPermissionOptionDisplayKind } from "@/lib/permissionRequest.js";

/** The positioning attribute of the settings block: Shift+Tab returns here from the first option. */
export const WORKFLOW_PERMISSION_SETTINGS_SELECTOR = '[data-testid="workflow-permission-settings"]';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The settings changed in the window and "the selected model is unavailable". Both pieces of state record which requestId they belong to, and a mismatch on read is treated as none:
 * when the same dialog instance switches requests, it does not rely on an effect to reset to zero: after a child component remounts by requestId it first reports the new request's state,
 * and the parent's reset effect runs later than it and would erase the newly reported "unavailable".
 */
export function usePermissionWorkflowSettings(requestId: string) {
  const [content, setContent] = useState<{
    requestId: string;
    value: WorkflowAskSettingsContent | undefined;
  } | null>(null);
  const [blocked, setBlocked] = useState<{ requestId: string; value: boolean } | null>(null);
  const onContentChange = useCallback(
    (value: WorkflowAskSettingsContent | undefined) => setContent({ requestId, value }),
    [requestId],
  );
  const onBlockedChange = useCallback(
    (value: boolean) => setBlocked({ requestId, value }),
    [requestId],
  );
  return {
    content: content?.requestId === requestId ? content.value : undefined,
    blocked: blocked?.requestId === requestId && blocked.value,
    onBlockedChange,
    onContentChange,
  };
}

/** Settings travel only with an approving answer: a rejection starts nothing, and Refine's next window comes back with the call the model changed. */
export function isWorkflowSettingsCarrier(option: SparkPermissionOption): boolean {
  const kind = getPermissionOptionDisplayKind(option.kind);
  return kind === "allowOnce" || kind === "allowAlways";
}

/** After settings are changed, the first two options spell out what this answer carries along; the other descriptions are unchanged. */
export function workflowAdjustedOptionDescriptionId(messageId: string | null): string | null {
  switch (messageId) {
    case "chat.permission.allowOnce.description":
      return "chat.permission.workflow.allowOnce.adjusted";
    case "chat.permission.workflow.allowForSession.description":
      return "chat.permission.workflow.allowForSession.adjusted";
    default:
      return messageId;
  }
}

/**
 * Shift+Tab on the first option: leaves the option list and lands on the last control of the settings block (the next stop when walking backward),
 * making the focus order consistent with the reading order. If the block is absent or has no focusable control it returns false, handing back to the option list's own cycle.
 */
export function focusLastWorkflowSettingsControl(root: HTMLElement | null): boolean {
  const block = root?.querySelector<HTMLElement>(WORKFLOW_PERMISSION_SETTINGS_SELECTOR);
  const controls = block?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  const last = controls === undefined ? undefined : controls[controls.length - 1];
  if (last === undefined) return false;
  last.focus();
  return true;
}
