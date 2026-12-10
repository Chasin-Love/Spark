import { Emitter, type Event } from "@spark/rpc";
import type { ContextComposition } from "@spark/shared/forge-protocol-v4";
import type { ISparkAgentService } from "#src/spark-agent/sparkAgent.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import {
  createWorkspaceSubscriptions,
  type WorkbenchState,
} from "#src/extensions/workbenchState.js";

// The context composition data pump (docs/plugins/extension-host.md section 9): the CLI is the only owner, and here only change notifications are forwarded
// (carrying only the revision number) and queries are made on demand. On a query the model has only one source: a draft carries the model selected as reported by the Renderer, and a formal session does not.

export interface ContextChange {
  sessionId: string;
  revision: number;
}

export interface ContextPump {
  get(sessionId: string): Promise<ContextComposition | null>;
  readonly onDidChange: Event<ContextChange>;
  dispose(): void;
}

export function createContextPump(deps: {
  agent: Pick<ISparkAgentService, "getContextComposition" | "onDynamicContextCompositionChanged">;
  workbench: WorkbenchState;
  logger: Pick<ServiceLogger, "debug" | "info">;
}): ContextPump {
  /** The last CLI revision number seen per session: reused when re-issuing the draft model change notification, and no revision number is made up. */
  const revisions = new Map<string, number>();
  const noteRevision = (sessionId: string, revision: number) => {
    if (revision > (revisions.get(sessionId) ?? -1)) revisions.set(sessionId, revision);
  };
  let active = false;
  const subscriptions = createWorkspaceSubscriptions(
    (workspace) => deps.agent.onDynamicContextCompositionChanged?.(workspace),
    (_workspace, event) => {
      noteRevision(event.sessionId, event.revision);
      changes.fire({ sessionId: event.sessionId, revision: event.revision });
    },
    (workspaceKey) => deps.logger.info(undefined, `context pump subscribed ${workspaceKey}`),
  );
  const changes = new Emitter<ContextChange>({
    // With no extension subscription, the CLI notification is not subscribed.
    onWillAddFirstListener: () => {
      active = true;
      subscriptions.sync(deps.workbench.workspaces());
      deps.logger.info(undefined, `context pump started workspaces=${subscriptions.size()}`);
    },
    onDidRemoveLastListener: () => {
      active = false;
      subscriptions.disposeAll();
      deps.logger.info(undefined, "context pump stopped");
    },
  });
  // A draft's selected model exists only in the Renderer: when it changes the CLI sends no notification, so one is added here to make the extension re-pull the preview.
  // Workspace subscriptions only grow and never shrink (see createWorkspaceSubscriptions).
  let draftModels = new Map<string, string>();
  const reportSubscription = deps.workbench.onDidChangeReport((report) => {
    if (active) subscriptions.sync(deps.workbench.workspaces());
    const next = new Map<string, string>();
    for (const session of report.sessions) {
      if (session.isDraft && session.draftModel) {
        next.set(session.sessionId, JSON.stringify(session.draftModel));
      }
    }
    const previous = draftModels;
    draftModels = next;
    if (!active) return;
    for (const [sessionId, model] of next) {
      const before = previous.get(sessionId);
      if (before === undefined || before === model) continue;
      deps.logger.info(undefined, `context changed by draft model sessionId=${sessionId}`);
      changes.fire({ sessionId, revision: revisions.get(sessionId) ?? 0 });
    }
  });

  return {
    async get(sessionId) {
      const session = deps.workbench.find(sessionId);
      // The session is not in the Renderer report: the Window Host does not know its workspace, so there is no CLI to query.
      if (!session || !deps.agent.getContextComposition) return null;
      const composition = await deps.agent.getContextComposition({
        workspacePath: session.workspace.workspacePath,
        ...(session.workspace.workspaceIdentity
          ? { workspaceIdentity: session.workspace.workspaceIdentity }
          : {}),
        sessionId,
        // A formal session carries no model: the CLI uses the session's own model (section 9).
        ...(session.isDraft && session.draftModel ? { modelSelection: session.draftModel } : {}),
      });
      if (composition) noteRevision(sessionId, composition.revision);
      deps.logger.debug(
        undefined,
        `context.get sessionId=${sessionId} draft=${session.isDraft} phase=${composition?.phase ?? "null"}`,
      );
      return composition;
    },
    onDidChange: changes.event,
    dispose() {
      reportSubscription.dispose();
      subscriptions.disposeAll();
      changes.dispose();
    },
  };
}
