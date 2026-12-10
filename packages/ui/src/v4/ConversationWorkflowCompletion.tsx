import { useMemo } from "react";
import type { WorkflowRunArtifactSummary } from "@spark/shared/forge-protocol-v4";
import {
  WorkflowCompletionCard,
  type WorkflowCompletionFigures,
} from "@/components/workflow-timeline/WorkflowCompletionCard.js";
import {
  completionArtifactLayout,
  completionPreviewIds,
} from "@/components/workflow-timeline/WorkflowCompletionArtifacts.js";
import type { WorkflowCompletionArtifact } from "@/components/workflow-timeline/WorkflowArtifactTile.js";
import {
  useWorkflowRunArtifacts,
  type WorkflowRunArtifactView,
} from "@/hooks/useWorkflowRunArtifacts.js";
import {
  WorkflowRunSaveSlotsBoundary,
  type WorkflowRunSaveSlots,
  type WorkflowRunSaveSlotsHost,
} from "@/project-workflow/WorkflowRunSaveControls.js";
import type { ConversationRowRenderContext } from "@/v4/conversationRowContext.js";
import { WorkflowArtifactTilePreview } from "@/app-shell/workflow-artifacts/WorkflowArtifactTilePreview.js";
import { useHasV4Conversation } from "@/v4/V4ConversationContext.js";
import type { WorkflowTurnCompletion } from "@/v4/workflowTurnCompletion.js";

/**
 * Placement of the completion card: connect the parsed completion facts to
 * the host callbacks and artifact data fetching. The presence of a callback is the gate (following `ConversationWorkflowDigests`): the expand arrow needs
 * `onOpenWorkflowRun` + sessionId + a joined `toolCallId`; tiles and pills need `onOpenWorkflowArtifact`
 * + sessionId (no toolCallId needed, the same gate as the notification row).
 *
 * The artifact list is **based on the notification payload** (persisted with the notification, present even after a cold restore), and when the session is present the existing artifact hook adds
 * byte size / source / dashboard spec / deliverable flag, and attaches a preview to the deliverable's frame. A host with no session context (static rendering,
 * replay) draws a cold-state card with only glyphs -- the same card, one layer less.
 */
export function ConversationWorkflowCompletion({
  completion,
  context,
  turnKey,
}: {
  completion: WorkflowTurnCompletion;
  context: ConversationRowRenderContext;
  turnKey: string;
}) {
  const hasConversation = useHasV4Conversation();
  const sessionId = context.sessionId ?? undefined;
  const { summary } = completion;
  const run = summary?.run;
  const candidates = context.workflowSaveCandidatesByRunId?.get(completion.runId);

  const figures: WorkflowCompletionFigures = {
    ...(completion.durationMs === undefined ? {} : { durationMs: completion.durationMs }),
    ...(run === undefined
      ? {}
      : {
          tokens: run.usage.spentTokens,
          subagents: run.actors.length,
          // The card does not say "steps": the fourth cell is the number of stages entered; a script without markers has none, and the cell is written `—`.
          ...(run.phases !== undefined && run.phases.length > 0
            ? { phases: run.phases.length }
            : {}),
        }),
  };
  const onOpenRun =
    context.onOpenWorkflowRun && sessionId && summary?.toolCallId
      ? () =>
          context.onOpenWorkflowRun?.({
            parentSessionId: sessionId,
            toolCallId: summary.toolCallId!,
            runId: completion.runId,
            workflowName: completion.name,
          })
      : undefined;
  // The open request is built from **the list in hand at the time**, so it is a factory taking parameters from the list rather than a closed callback:
  // The cold state has only the notification payload (with `contentType`, without `sourcePath`), and on the live path
  // `WorkflowCompletionWithData` rebuilds it once from the completed list, so the source can be carried. The host decides from `contentType`
  // to open an html artifact directly as a browser tab.
  const openArtifactFrom =
    context.onOpenWorkflowArtifact && sessionId
      ? (artifacts: readonly WorkflowCompletionArtifact[]) => (artifactId: string) => {
          const artifact = artifacts.find((candidate) => candidate.id === artifactId);
          context.onOpenWorkflowArtifact?.({
            parentSessionId: sessionId,
            runId: completion.runId,
            artifactId,
            ...(artifact?.title === undefined ? {} : { title: artifact.title }),
            ...(artifact?.contentType === undefined ? {} : { contentType: artifact.contentType }),
            ...(artifact?.sourcePath === undefined ? {} : { sourcePath: artifact.sourcePath }),
          });
        }
      : undefined;
  const onOpenArtifact = openArtifactFrom?.(completion.artifacts);

  // The pair of controls in the header (docs/dynamic-workflow/transcript-and-notifications.md "Saving the run,
  // and running it again"). The two gates are at the supply point of `onSendWorkflowSaveRequest`, in the same place as Resume;
  // the chip is unaffected by the gate -- it says whether that file exists on disk, not whether this card can act on it.
  const saveHost: WorkflowRunSaveSlotsHost = {
    sessionId: sessionId ?? undefined,
    workspacePath: context.workspacePath,
    ...(context.workspaceIdentity === undefined
      ? {}
      : { workspaceIdentity: context.workspaceIdentity }),
    ...(context.workspaceRemoteSessionId === undefined
      ? {}
      : { remoteSessionId: context.workspaceRemoteSessionId }),
    runId: completion.runId,
    runName: completion.name,
    ...(candidates === undefined ? {} : { candidates }),
    canSave: context.onSendWorkflowSaveRequest !== undefined,
    ...(context.onSendWorkflowSaveRequest === undefined
      ? {}
      : { sendLead: context.onSendWorkflowSaveRequest }),
  };

  const shared = {
    artifactsTruncated: completion.artifactsTruncated,
    figures,
    name: completion.name,
    testIdKey: turnKey,
    ...(onOpenRun === undefined ? {} : { onOpenRun }),
    ...(onOpenArtifact === undefined ? {} : { onOpenArtifact }),
  };

  // No session context (static rendering, replay): it is just the original card, with no control at all (spec "Gates").
  if (!hasConversation || sessionId === undefined) {
    return <WorkflowCompletionCard {...shared} artifacts={completion.artifacts} />;
  }
  return (
    <WorkflowRunSaveSlotsBoundary host={saveHost}>
      {(slots) => (
        <WorkflowCompletionWithData
          completion={completion}
          live={run?.artifacts}
          sessionId={sessionId}
          shared={withSaveSlots(shared, slots)}
          theme={context.theme}
          {...(openArtifactFrom === undefined ? {} : { openArtifactFrom })}
        />
      )}
    </WorkflowRunSaveSlotsBoundary>
  );
}

/** Merge the two slots into the card's common props; an absent slot does not write a key (exactOptionalPropertyTypes). */
function withSaveSlots<T extends object>(shared: T, slots: WorkflowRunSaveSlots | null): T {
  if (slots === null) return shared;
  return {
    ...shared,
    ...(slots.leading === null ? {} : { headerLeading: slots.leading }),
    ...(slots.trailing === null ? {} : { headerTrailing: slots.trailing }),
  };
}

/**
 * The notification payload's list + the hook view's supplement. Order and identity belong to the payload (it is the fact at the moment of the notification, and the deliverable is already first);
 * when the payload was truncated (over 8), extra artifacts in the journal are appended at the end, entering the index or "N more". Either source of the flag and the note
 * counts (old payloads lack these two keys, and the hook fills them back from the journal).
 */
function mergeCompletionArtifacts(
  base: readonly WorkflowCompletionArtifact[],
  views: readonly WorkflowRunArtifactView[],
): WorkflowCompletionArtifact[] {
  const byId = new Map(views.map((view) => [view.id, view] as const));
  const merged = base.map((artifact) => {
    const view = byId.get(artifact.id);
    if (view === undefined) return artifact;
    byId.delete(artifact.id);
    return {
      ...artifact,
      version: Math.max(artifact.version ?? 1, view.version),
      ...(view.contentType === undefined ? {} : { contentType: view.contentType }),
      ...(view.bytes === undefined ? {} : { bytes: view.bytes }),
      ...(view.sourcePath === undefined ? {} : { sourcePath: view.sourcePath }),
      ...(view.spec === undefined ? {} : { spec: view.spec }),
      ...(view.description === undefined ? {} : { description: view.description }),
      ...(view.primary === true ? { primary: true as const } : {}),
      itemCount: view.itemCount,
    } satisfies WorkflowCompletionArtifact;
  });
  for (const view of byId.values()) {
    merged.push({
      id: view.id,
      kind: view.kind,
      version: view.version,
      itemCount: view.itemCount,
      ...(view.title === undefined ? {} : { title: view.title }),
      ...(view.contentType === undefined ? {} : { contentType: view.contentType }),
      ...(view.bytes === undefined ? {} : { bytes: view.bytes }),
      ...(view.sourcePath === undefined ? {} : { sourcePath: view.sourcePath }),
      ...(view.spec === undefined ? {} : { spec: view.spec }),
      ...(view.description === undefined ? {} : { description: view.description }),
      ...(view.primary === true ? { primary: true as const } : {}),
    });
  }
  return merged;
}

function WorkflowCompletionWithData({
  completion,
  live,
  openArtifactFrom,
  sessionId,
  shared,
  theme,
}: {
  completion: WorkflowTurnCompletion;
  live: readonly WorkflowRunArtifactSummary[] | undefined;
  /** Factory of the open request; absent means the host gave no open capability (the gate is the same as `shared.onOpenArtifact`). */
  openArtifactFrom?: (
    artifacts: readonly WorkflowCompletionArtifact[],
  ) => (artifactId: string) => void;
  sessionId: string;
  shared: Omit<Parameters<typeof WorkflowCompletionCard>[0], "artifacts" | "renderPreview">;
  theme: ConversationRowRenderContext["theme"];
}) {
  const state = useWorkflowRunArtifacts({
    sessionId,
    runId: completion.runId,
    ...(live === undefined ? {} : { live }),
  });
  const artifacts = useMemo(
    () => mergeCompletionArtifacts(completion.artifacts, state.artifacts),
    [completion.artifacts, state.artifacts],
  );
  // `artifactsTruncated` says the **notification payload** was cut at 8 items, but the list drawn here has already been
  // completed by the live projection / journal (a run with many artifacts is the norm), while `+N` and "N more" still follow the payload's flag and are written as an ellipsis -- the user sees
  // "... more", though the number is actually already known. When the list is complete the flag is void; only with an old CLI (the journal cannot be queried) or before it has
  // answered is it still an ellipsis, and then the number is truly unknown.
  const artifactsTruncated = shared.artifactsTruncated === true && !state.complete;
  const renderPreview = (artifact: WorkflowCompletionArtifact) => (
    <WorkflowArtifactTilePreview
      artifact={artifact}
      key={`${artifact.id}:${artifact.version ?? 1}`}
      runId={completion.runId}
      sessionId={sessionId}
      theme={theme}
    />
  );
  // Only the frames actually drawn get a preview -- today only the deliverable row has a frame; the index row and "N more" do not read bytes.
  const previewIds = useMemo(
    () => completionPreviewIds(completionArtifactLayout(artifacts, artifactsTruncated)),
    [artifacts, artifactsTruncated],
  );
  // Rebuild the callback once from the completed list: the `sourcePath` missing on the payload and the `contentType` missing on an old payload
  // are both filled back from the journal / live projection, so the click carries everything.
  const onOpenArtifact = openArtifactFrom?.(artifacts);
  return (
    <WorkflowCompletionCard
      {...shared}
      {...(onOpenArtifact === undefined ? {} : { onOpenArtifact })}
      artifactsTruncated={artifactsTruncated}
      artifacts={artifacts}
      renderPreview={(artifact) =>
        previewIds.has(artifact.id) ? renderPreview(artifact) : undefined
      }
    />
  );
}
