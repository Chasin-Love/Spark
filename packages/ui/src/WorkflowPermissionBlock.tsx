import { ChevronRightIcon } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";
import type { SparkPermissionRequest } from "@spark/shared";
import { CodeBlock } from "@/components/ai-elements/code-block.js";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.js";
import { cn } from "@/components/lib/utils.js";
import { buildWorkflowTimeline } from "@/components/workflow-timeline/timeline-model.js";
import { workflowPhasesDetail } from "@/components/workflow-timeline/timeline-summary.js";
import { WorkflowCardHeader } from "@/components/workflow-timeline/WorkflowCardChrome.js";
import { WorkflowTimeline } from "@/components/workflow-timeline/WorkflowTimeline.js";
import {
  formatWorkflowArgValue,
  isWorkflowAmendPredecessorLive,
  readWorkflowAdjustableSettings,
  readWorkflowAmendPredecessor,
  readWorkflowAmendScriptInherited,
  readWorkflowAmendTarget,
  readWorkflowMaxConcurrency,
  readWorkflowName,
  readWorkflowSaved,
  readWorkflowScript,
  readWorkflowSubagentModel,
  workflowScriptNamesModels,
  type WorkflowSavedSource,
} from "@/ToolCallBlocks/renderers/createWorkflowInput.js";
import {
  describeWorkflowSubagentModel,
  workflowSubagentModelText,
  workflowSubagentModelTooltip,
} from "@/components/workflow-timeline/subagent-model-label.js";
import { WorkflowAskSettings } from "@/components/workflow-timeline/WorkflowAskSettingsLines.js";
import { WorkflowAskPlainSettings } from "@/components/workflow-timeline/WorkflowAskSettingsParts.js";
import type { WorkflowAskSettingsContent } from "@/components/workflow-timeline/workflowAskSettings.js";
import { useWorkflowSubagentModelProviderName } from "@/hooks/useWorkflowSubagentModelProviderName.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { isAmendWorkflowToolCall, isFillWorkflowHoleToolCall } from "@/lib/workflowToolNames.js";
import { readWorkflowHoleTarget } from "@/ToolCallBlocks/renderers/createWorkflowHoleInput.js";
import { narrowTimelineToFill } from "@/components/workflow-timeline/timeline-holes.js";
import { WorkflowPermissionHoles } from "@/WorkflowPermissionHoles.js";

/**
 * The saved-source badge: this run's script comes from a file in the project, not a freshly written snippet from the model.
 *
 * Deliberately just one line plus an arguments table, placed **above** the timeline: the graph remains the decision subject; source and arguments are the
 * prior fact "which copy is running, with what parameters", read before the graph. The badge expresses no trust - invariant 1: saving creates no trust.
 */
function WorkflowSavedSourceBadge({ saved }: { saved: WorkflowSavedSource }) {
  const { intl } = useSparkIntl();

  const savedLabel = intl.formatMessage({ id: "chat.permission.workflow.saved.badge" });
  const scopeLabel =
    saved.scope === "project"
      ? intl.formatMessage({ id: "chat.permission.workflow.saved.scope.project" })
      : saved.scope;
  const argsLabel = intl.formatMessage({ id: "chat.permission.workflow.saved.args" });
  const argEntries = Object.entries(saved.args);

  return (
    <div
      className="space-y-1.5 rounded-lg border border-border bg-surface px-2.5 py-2"
      data-workflow-saved-source="true"
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="shrink-0 text-ui-sm font-medium text-foreground-subtle">
          {scopeLabel === undefined ? savedLabel : `${savedLabel} · ${scopeLabel}`}
        </span>
        <span
          className="min-w-0 flex-1 truncate font-mono text-ui-sm text-foreground-subtlest"
          data-workflow-saved-name="true"
          title={saved.path ?? saved.name}
        >
          {saved.name}
        </span>
      </div>

      {saved.path === undefined ? null : (
        <p
          className="min-w-0 truncate font-mono text-ui-xs text-foreground-subtlest"
          data-workflow-saved-path="true"
          title={saved.path}
        >
          {saved.path}
        </p>
      )}

      {argEntries.length === 0 ? null : (
        <dl
          className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 pt-0.5"
          data-workflow-saved-args="true"
          aria-label={argsLabel}
        >
          {argEntries.map(([key, value]) => (
            <Fragment key={key}>
              <dt className="font-mono text-ui-sm text-foreground-subtlest">{key}</dt>
              <dd className="min-w-0 break-words font-mono text-ui-sm text-foreground-subtle">
                {formatWorkflowArgValue(value)}
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
    </div>
  );
}

/**
 * The run confirmation block for CreateWorkflow / AmendWorkflow (docs/dynamic-workflow/presentation.md "The confirmation window"): header (question +
 * name, with only `N phases` on the right - since 2026-09-09 there is no "compiled" lamp and no counting sub-agents or steps) + lineage (revisions only) + two run
 * settings (model on top, ceiling below; when the agent backfilled `adjustable_settings` the values in the sentence are editable) + saved badge + **timeline** + collapsed script.
 * Deny / Refine / Run still come from PermissionDialog; changed settings go back to it via `onSettingsChange` and are sent with the Allow answer.
 *
 * A revision's confirmation window appears only when the predecessor is a run from **another session** (or a run the user stopped by hand): the question becomes "Amend this workflow?", and the lineage row says which run it changes and whether it is still running.
 *
 * Permission blocks normally forbid collapsing (see the comment on PermissionDialog getPermissionBlockInteraction); the timeline and name
 * are decision-critical and non-collapsible, while the script is the audit-detail layer.
 */
export function WorkflowPermissionBlock({
  onSettingsBlockedChange,
  onSettingsChange,
  remoteSessionId,
  request,
  sessionModel,
  settingsDisabled = false,
  workspaceIdentity,
  workspacePath,
}: {
  /** The selected sub-agent model is unavailable: Allow waits for the user to pick another. */
  onSettingsBlockedChange?: (blocked: boolean) => void;
  /** Settings the user changed in the window: only changed fields; changing everything back yields undefined. */
  onSettingsChange?: (content: WorkflowAskSettingsContent | undefined) => void;
  remoteSessionId?: string;
  request: SparkPermissionRequest;
  /** The session's current model: the name of the "session model" item. */
  sessionModel?: { providerId: string; modelId: string };
  /** Answer in flight: controls and options disabled together. */
  settingsDisabled?: boolean;
  workspaceIdentity?: string;
  /** Scope of the session model list (given by PermissionDialog): the model menu and provider names both read from it. */
  workspacePath?: string;
}) {
  const { intl } = useSparkIntl();

  // A v4 ask's raw is the tool input (product-projection's detail: payload.input),
  // sharing create-workflow.tsx's read rules with the chat card, avoiding two places parsing the same input separately.
  const scriptText = readWorkflowScript(request.raw);
  const workflowName = readWorkflowName(request.raw);
  const saved = readWorkflowSaved(request.raw);
  // Revision is judged by tool name (kind / title is the tool name attached to the v4 ask); lineage holds only for revisions.
  const amend = isAmendWorkflowToolCall(request);
  // The hole-fill confirmation window (docs/dynamic-workflow/launch.md "Approval"): the question becomes "Fill this hole?", and the timeline draws the fill's
  // draft phase line (new stops between ghosted neighbors on both sides). Name and type are backfilled by the tool in the input's `hole` block.
  const fill = isFillWorkflowHoleToolCall(request);
  const holeTarget = fill ? readWorkflowHoleTarget(request.raw) : undefined;
  const amendTarget = amend ? readWorkflowAmendTarget(request.raw) : undefined;
  const predecessor = amend ? readWorkflowAmendPredecessor(request.raw) : undefined;
  // This revision reuses the predecessor's script:
  // the script in the input is the CLI-backfilled copy - the graph and collapse draw the script about to run as usual, and the lineage row adds "script unchanged".
  const scriptInherited = amend && readWorkflowAmendScriptInherited(request.raw);
  // Concurrency ceiling: Create and Amend share the same
  // input field, so no fork by tool name - what is approved is "run at this ceiling", and both windows must say it. By the time the input gets here
  // it has been through resolveInput's clamp, so the number in the window is the bound that will take effect.
  const maxConcurrency = readWorkflowMaxConcurrency(request.raw);
  // Sub-agent model: a "condition the user raised themselves" of the same family as the concurrency ceiling,
  // and even more worth saying out loud - what is approved is "let these sub-agents run on another model". By the time the input gets here it has been resolved
  // by resolveInput into the canonical string, so the id in the window is the one actually used. The main agent is unaffected, so the copy only mentions sub-agents.
  const subagentModel = readWorkflowSubagentModel(request.raw);
  // The agent says which adjustments this host can apply (docs/dynamic-workflow/launch.md "Adjusting the settings in the
  // window"); absent (old agent) means drawing only the fields the call set, as plain text - changes the agent would drop are not offered in the window.
  const adjustable = readWorkflowAdjustableSettings(request.raw);
  // The model list is readable only with its scope; when unreadable the model row degrades to a sentence, while the ceiling stays adjustable.
  const hasModelScope = Boolean(workspacePath?.trim() || workspaceIdentity?.trim());
  // The canonical string goes only into the tooltip: the screen says the model name (plus thinking effort when needed), with the same naming rule as the model menu.
  const subagentModelProviderName = useWorkflowSubagentModelProviderName(workspacePath);
  const describedSubagentModel = useMemo(
    () =>
      subagentModel === undefined
        ? undefined
        : describeWorkflowSubagentModel(subagentModel, {
            formatMessage: intl.formatMessage.bind(intl),
            ...(subagentModelProviderName === undefined
              ? {}
              : { providerName: subagentModelProviderName }),
          }),
    [intl, subagentModel, subagentModelProviderName],
  );

  // An empty graph (not a single ask / files.* in the script) is not worth an empty track; same judgment as the chat card.
  const display = request.display?.kind === "create_workflow" ? request.display : null;
  const causalityGraph =
    display?.causalityGraph !== undefined && display.causalityGraph.steps.length > 0
      ? display.causalityGraph
      : undefined;
  const hasGraph = causalityGraph !== undefined;
  const holeId = holeTarget?.holeId;
  const holeName = holeTarget?.name;
  const model = useMemo(() => {
    if (causalityGraph === undefined) return undefined;
    if (holeId === undefined) return buildWorkflowTimeline(causalityGraph, undefined);
    const labels = new Map(holeName === undefined ? [] : [[holeId, { name: holeName }]]);
    const whole = buildWorkflowTimeline(causalityGraph, undefined, labels);
    return narrowTimelineToFill(whole, holeId) ?? whole;
  }, [causalityGraph, holeId, holeName]);

  // With a graph the script defaults to collapsed; a zero-step script has no graph to see, code is the only content, default expanded.
  const [scriptOpen, setScriptOpen] = useState(!hasGraph);

  // PermissionDialog reuses the same component instance across requests (resetting internal state only by requestId),
  // so a new request must return to the default collapsed state, or the previous expansion leaks into the next workflow.
  useEffect(() => {
    setScriptOpen(!hasGraph);
  }, [hasGraph, request.requestId]);

  const fallbackName = intl.formatMessage({ id: "chat.toolCall.workflow.fallbackName" });
  const title = intl.formatMessage({
    id: fill
      ? "chat.permission.workflow.hole.title"
      : amend
        ? "chat.permission.workflow.amend.title"
        : "chat.permission.workflow.title",
  });
  const amendsLabel = intl.formatMessage({ id: "chat.permission.workflow.amends" });
  const stillRunningLabel = intl.formatMessage({ id: "chat.permission.workflow.amends.running" });
  const scriptUnchangedLabel = intl.formatMessage({
    id: "chat.permission.workflow.amends.scriptUnchanged",
  });
  const scriptToggleLabel = intl.formatMessage({
    id: scriptOpen ? "chat.permission.workflow.hideScript" : "chat.permission.workflow.showScript",
  });
  const detail =
    model === undefined
      ? undefined
      : workflowPhasesDetail(intl.formatMessage.bind(intl), model, causalityGraph);

  return (
    <div className="space-y-3" data-workflow-permission-block="true">
      {/* The question comes first: the dialog's common title "Permission needed" sits right above it, and read together the two sentences form the complete decision question;
          the name follows, serving as the title of the timeline below it. */}
      <WorkflowCardHeader
        detail={detail}
        expanded
        kind={title}
        name={fill ? (holeName ?? holeId ?? fallbackName) : (workflowName ?? fallbackName)}
      />

      {/* Hole rows (docs/dynamic-workflow/presentation.md "Holes on the timeline"): the holes that are still open and their types,
          plus the sentence "The run pauses when it reaches a hole". */}
      <WorkflowPermissionHoles holes={causalityGraph?.holes} />

      {/* Lineage row (only for revisions): right next to the name row, and together with it forms the heading "what is being changed this time"; when the predecessor is still running
          it adds one more sentence, "will be stopped" - what the user approves is not only a new script but also stopping a run that is currently running. */}
      {amendTarget === undefined ? null : (
        <div
          className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5"
          data-workflow-amends="true"
          {...(isWorkflowAmendPredecessorLive(predecessor)
            ? { "data-workflow-amends-live": "true" }
            : {})}
          {...(scriptInherited ? { "data-workflow-amends-script-inherited": "true" } : {})}
        >
          <span className="shrink-0 text-ui-xs text-foreground-subtlest">{amendsLabel}</span>
          <span
            className="min-w-0 truncate font-mono text-ui-xs text-foreground-subtlest"
            title={amendTarget}
          >
            {amendTarget}
          </span>
          {scriptInherited ? (
            <span className="shrink-0 text-ui-xs text-foreground-subtlest">
              · {scriptUnchangedLabel}
            </span>
          ) : null}
          {isWorkflowAmendPredecessorLive(predecessor) ? (
            <span className="shrink-0 text-ui-xs text-warning">· {stillRunningLabel}</span>
          ) : null}
        </div>
      )}

      {/* Two run settings: the same family as the lineage row, "what constrains this run", right after it and before the source badge.
          When adjustable both sentences are always present (saying what will happen even if untouched); they remount by requestId, and changing the request returns to the starting point of the new inputs. */}
      {adjustable === undefined ? (
        <WorkflowAskPlainSettings
          maxConcurrency={maxConcurrency}
          scriptNamesModels={workflowScriptNamesModels(request.raw)}
          subagentModel={
            describedSubagentModel === undefined
              ? undefined
              : {
                  text: workflowSubagentModelText(
                    intl.formatMessage.bind(intl),
                    describedSubagentModel,
                  ),
                  tooltip: workflowSubagentModelTooltip(
                    intl.formatMessage.bind(intl),
                    describedSubagentModel,
                  ),
                }
          }
        />
      ) : (
        <WorkflowAskSettings
          key={request.requestId}
          adjustable={{
            ...adjustable,
            subagentModel: adjustable.subagentModel && hasModelScope,
          }}
          disabled={settingsDisabled}
          input={request.raw}
          scope={{
            workspacePath: workspacePath ?? "",
            ...(workspaceIdentity === undefined ? {} : { workspaceIdentity }),
            ...(remoteSessionId === undefined ? {} : { remoteSessionId }),
            ...(sessionModel === undefined ? {} : { sessionModel }),
          }}
          {...(onSettingsChange === undefined ? {} : { onContentChange: onSettingsChange })}
          {...(onSettingsBlockedChange === undefined
            ? {}
            : { onBlockedChange: onSettingsBlockedChange })}
        />
      )}

      {saved ? <WorkflowSavedSourceBadge saved={saved} /> : null}

      {model === undefined ? null : <WorkflowTimeline className="py-1" model={model} />}

      {scriptText ? (
        <Collapsible open={scriptOpen} onOpenChange={setScriptOpen}>
          <CollapsibleTrigger className="flex min-w-0 items-center gap-1 rounded-md py-0.5 text-left text-ui-xs font-medium text-foreground-subtlest transition-colors hover:text-foreground-subtle">
            <ChevronRightIcon
              className={cn("size-3.5 shrink-0 transition-transform", scriptOpen && "rotate-90")}
            />
            <span className="min-w-0 truncate">{scriptToggleLabel}</span>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-1.5">
            {/* Height-limited and scrollable: a long script no longer stretches the confirmation window tall. */}
            <div className="max-h-72 overflow-auto" data-testid="workflow-script-scroll">
              <CodeBlock
                code={scriptText}
                language="typescript"
                renderMermaid={false}
                showLineNumbers
              />
            </div>
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}
