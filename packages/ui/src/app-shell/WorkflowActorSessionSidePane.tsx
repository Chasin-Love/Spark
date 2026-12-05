import { memo, useEffect, useMemo } from "react";
import { HourglassIcon } from "lucide-react";
import type { MessageFileLinkTarget } from "@/components/ai-elements/message.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
import type { WorkflowActorSessionSidePaneTab } from "@/lib/workspaceSidePane.js";
import { workflowActorStartState } from "@/app-shell/workflowRunPanel.js";
import type { PaneWorkspaceScope } from "@/v4/paneLayoutStore.js";
import { SessionPane } from "@/v4/SessionPane.js";
import { useConversationProjection } from "@/v4/useConversationProjection.js";
import { useV4Conversation, V4PaneConversationProvider } from "@/v4/V4ConversationContext.js";

interface WorkflowActorSessionSidePaneProps {
  tab: WorkflowActorSessionSidePaneTab;
  focused: boolean;
  onOpenBrowserUrl?: (url: string) => void;
  onOpenCodeViewer?: (source: CodeViewerSource) => void;
  onOpenFileLink?: (target: MessageFileLinkTarget) => void;
}

/**
 * The not-started placeholder. A tab opened from a not-yet-started pill on a card lands here.
 *
 * The wording only says "not started yet" and explains it will appear on its own - which is true (the gate reads the live projection), and it keeps the user from clicking
 * a retry that does not exist. State is not conveyed by color alone: icon + title + body all say the same thing.
 */
function WorkflowActorNotStarted() {
  const { intl } = useSparkIntl();
  return (
    <div
      className="flex h-full flex-col items-center justify-center px-6 text-center"
      data-testid="workflow-actor-not-started"
    >
      <HourglassIcon className="size-8 text-foreground-subtlest" />
      <p className="mt-3 text-ui-base font-medium text-foreground">
        {intl.formatMessage({ id: "chat.toolCall.workflow.run.actor.notStarted.title" })}
      </p>
      <p className="mt-1 text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: "chat.toolCall.workflow.run.actor.notStarted.body" })}
      </p>
    </div>
  );
}

/**
 * Gate + nested read-only SessionPane.
 *
 * The gate's input is the **parent session's** `workflowRuns` projection (per `WorkflowRunSidePane`: run state is the parent session's
 * authoritative projection, not this panel's local cache). Leases are reference-counted and the parent session is usually already subscribed by the main panel,
 * so this read opens no extra connection.
 *
 * On `notStarted` the **whole SessionPane does not mount** - rather than rendering a hidden one. Subscription happens
 * inside SessionPane at `layer.acquire(actorSessionId)`; only not mounting truly means no failed subscription,
 * and no projection store stuck at error waiting for a manual retry.
 */
const WorkflowActorSessionContent = memo(function WorkflowActorSessionContent({
  tab,
  focused,
  onOpenBrowserUrl,
  onOpenCodeViewer,
  onOpenFileLink,
}: WorkflowActorSessionSidePaneProps) {
  const { layer } = useV4Conversation();

  // The parent session lease uses **render-time synchronous connect** (`useMemo`, same as `ReadyV4PaneConversationProvider`),
  // not `WorkflowRunSidePane`'s `useEffect` + `setLease`. The difference matters: the effect version's **first frame**
  // has no projection, so the gate can only judge unknown, and SessionPane then mounts for one frame, subscribing once to a not-yet-existing session and failing.
  // A failed store then lives a full 30 seconds with status:"error" in SessionDataLayer's keep-warm,
  // and the acquire when the gate later opens reuses it directly (refCount++, no connect) - exactly the dead panel this was meant to fix.
  // A details page can afford being one frame late (it just paints an empty state first); this gate cannot.
  const lease = useMemo(() => layer.acquire(tab.parentSessionId), [layer, tab.parentSessionId]);
  useEffect(() => () => lease.release(), [lease]);

  const snapshot = useConversationProjection(lease).snapshot;
  const gate = useMemo(
    () =>
      workflowActorStartState(snapshot?.workflowRuns?.runs, {
        runId: tab.runId,
        siteId: tab.siteId,
        ordinal: tab.ordinal,
        ...(tab.actorSessionId === undefined ? {} : { actorSessionId: tab.actorSessionId }),
      }),
    [snapshot?.workflowRuns, tab.actorSessionId, tab.ordinal, tab.runId, tab.siteId],
  );

  // `unknown` and `started` both subscribe as usual: the former is normal after a run is evicted / cold-recovered, and subscribing directly is
  // transcript's only path; on real failure the existing error + manual retry panel stays. A slot with no session id
  // (a tab opened from a not-started pill) can only hold a placeholder - the gate reads the live projection and self-heals once the actor appears with a session.
  if (gate.state === "notStarted" || gate.sessionId === undefined) {
    return <WorkflowActorNotStarted />;
  }

  return (
    <SessionPane
      paneId={tab.id}
      sessionId={gate.sessionId}
      readOnly
      allowWorkspaceFileRewind
      focused={focused}
      telemetryVisible={focused}
      workspacePath={tab.workspacePath}
      workspaceIdentity={tab.workspaceIdentity}
      remoteSessionId={tab.remoteSessionId}
      onOpenBrowserUrl={onOpenBrowserUrl}
      onOpenCodeViewer={onOpenCodeViewer}
      onOpenFileLink={onOpenFileLink}
    />
  );
});

/**
 * The transcript of one dwf actor instance.
 *
 * Composed per `SubagentSessionSidePane`: pane scope + a nested **read-only** `SessionPane`. Other than the not-started
 * gate there is no data-fetching logic of its own here, and that is exactly what making actor sessions real persistent sessions buys -
 * live streaming, cold recovery, and review after the run ends are all handled by the existing SessionPane pipeline.
 *
 * Two **deliberate** differences from the subagent panel:
 *
 * - No `onOpenSubagentSession`: subagent is off in the actor's tool surface (the engine spec's
 *   "Actor tool surface"), there is no nested drill-down to click, so no entry should be shown.
 * - No `rootSessionId`: an actor session is in no subagent tree. Inventing a root would make this read-only panel
 *   subscribe to a session unrelated to it.
 */
export const WorkflowActorSessionSidePane = memo(function WorkflowActorSessionSidePane({
  tab,
  focused,
  onOpenBrowserUrl,
  onOpenCodeViewer,
  onOpenFileLink,
}: WorkflowActorSessionSidePaneProps) {
  const scope = useMemo<PaneWorkspaceScope>(
    () => ({
      workspacePath: tab.workspacePath,
      ...(tab.workspaceIdentity ? { workspaceIdentity: tab.workspaceIdentity } : {}),
      ...(tab.remoteSessionId ? { remoteSessionId: tab.remoteSessionId } : {}),
    }),
    [tab.remoteSessionId, tab.workspaceIdentity, tab.workspacePath],
  );

  return (
    <V4PaneConversationProvider scope={scope}>
      <WorkflowActorSessionContent
        tab={tab}
        focused={focused}
        onOpenBrowserUrl={onOpenBrowserUrl}
        onOpenCodeViewer={onOpenCodeViewer}
        onOpenFileLink={onOpenFileLink}
      />
    </V4PaneConversationProvider>
  );
});
