import type { BrowserViewCloseTabNotification } from "@spark/shared";
import type { BrowserGuestExecutionContext } from "./browserGuestManager.js";

/** Build the owner-scope subset the main-to-renderer close notification needs; the rest of the full execution context is irrelevant to the renderer. */
export type BrowserCloseTabNotificationOwner = Pick<
  BrowserGuestExecutionContext,
  "workspaceKey" | "sessionId" | "remoteSessionId"
>;

/**
 * Convert the main-side tab owner into a close notification the renderer can route.
 *
 * The old payload had only tabId, so the renderer could only look inside the "currently active workspace" side pane state;
 * when the user had switched to another workspace, the notification was silently dropped, leaving an unclosable ghost tab in the original workspace's persisted state.
 * With the owner scope, the renderer can locate the corresponding workspace's side pane directly and delete the tab in memory.
 *
 * Extracted as a pure function so the field mapping is unit-testable: inlined in the manager construction callback of `index.ts`,
 * the Electron entry never reaches unit tests, and `closeTabFromRenderer` goes through `notifyRenderer=false` and bypasses this,
 * leaving the whole Agent close notification chain's field assembly without any test guard.
 *
 * owner may be omitted: internal paths like recovery-orphan have only tabId, and the renderer then falls back to "current workspace only" semantics.
 */
export function buildBrowserViewCloseTabNotification(
  tabId: string,
  owner?: BrowserCloseTabNotificationOwner,
): BrowserViewCloseTabNotification {
  if (!owner) return { tabId };
  return {
    tabId,
    workspaceKey: owner.workspaceKey,
    sessionId: owner.sessionId,
    // Only a remote workspace has remoteSessionId; a local workspace must leave the field absent rather than explicitly undefined,
    // because the renderer distinguishes scopes by whether `payload.remoteSessionId` exists.
    ...(owner.remoteSessionId ? { remoteSessionId: owner.remoteSessionId } : {}),
  };
}
