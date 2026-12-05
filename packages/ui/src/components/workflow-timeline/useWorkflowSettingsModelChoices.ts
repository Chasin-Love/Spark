// ============================================================
// The selection surface for the sub-agent model: shared by the "Configure" popover and the confirmation window
// ============================================================
// docs/dynamic-workflow/presentation.md「The settings popover」「The confirmation window」。
//
// Pulled out of WorkflowRunSettingsPopover.tsx: the two places choose the same thing (which model the sub-agents run on), so they should be the same
// list (the composer's model menu, session model first), the same trigger copy, and the same "changing the model takes the default thinking level" rule.
// If each wrote its own, one day the models selectable in the confirmation window would differ from those selectable in the popover.

import { useCallback, useMemo } from "react";
import { completeNewModelSelection } from "@spark/provider";
import { SPARK_AGENT_PROVIDER, type SparkConfigOption } from "@spark/shared";
import { useModelSelectionView } from "@/hooks/useModelSelectionView.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { buildRegistryModelSelectGroups } from "@/lib/modelSelectionGroups.js";
import { resolveModelThoughtOption } from "@/lib/modelThoughtOption.js";
import { encodeCustomModelValue } from "@/lib/sparkCustomModelValue.js";
import { parseModelPickerValue } from "@/lib/sparkSessionProjection.js";
import type { ModelSelectGroup, ModelSelectGroupItem } from "@/ModelConfigSelect.js";
import { formatProviderModelLabel } from "@/v4/composer/modelTriggerDisplay.js";
import { describeWorkflowSubagentModel } from "./subagent-model-label.js";
import {
  workflowRunSettingsModelCanonical,
  type WorkflowRunSettingsModel,
} from "./workflowRunSettings.js";

/** The value of the "session model" item in the menu: it falls outside the value range of encodeCustomModelValue, so it cannot collide with a real model. */
const SESSION_MODEL_VALUE = "workflow-settings:session-model";

/** The model list's scope and the session model: given by the host. */
export interface WorkflowSettingsModelScope {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  /** The session's current model (the first item and the trigger use its name); when absent the first item says only "session model". */
  sessionModel?: { providerId: string; modelId: string };
}

/** What one model choice looks like on screen. */
export interface WorkflowSettingsModelFace {
  /** The menu value (the session model is a placeholder value). */
  value: string;
  /** The name on the trigger: the session model's name, or the human-readable name of the canonical string. */
  triggerLabel: string;
  /** The list loaded but cannot find it: deleted or disabled. */
  unavailable: boolean;
  /** Its thinking level; null when there are no levels (or unavailable). */
  thoughtOption: SparkConfigOption | null;
}

export function useWorkflowSettingsModelChoices(scope: WorkflowSettingsModelScope) {
  const { intl } = useSparkIntl();
  const format = useCallback(
    (id: string, values?: Record<string, string | number>) => intl.formatMessage({ id }, values),
    [intl],
  );
  const modelRead = useModelSelectionView(
    scope.workspacePath,
    scope.remoteSessionId,
    scope.workspaceIdentity,
  );
  const view = modelRead.state.status === "ready" ? modelRead.state.view : null;
  const groups: ModelSelectGroup[] = useMemo(
    () =>
      view === null
        ? []
        : buildRegistryModelSelectGroups(SPARK_AGENT_PROVIDER, view, {
            apiKeyLabel: format("settings.modelProvider.apiKey"),
            apiKeyBadgeLabel: format("settings.modelProvider.connectionMode.apiKeyBadge"),
            codingPlanLabel: format("settings.modelProvider.connectionMode.codingPlan"),
            codingPlanBadgeLabel: format("settings.modelProvider.connectionMode.codingPlanBadge"),
            startPlanLabel: format("settings.modelProvider.connectionMode.startPlan"),
            startPlanBadgeLabel: format("settings.modelProvider.connectionMode.startPlanBadge"),
            teamPlanBadgeLabel: format("settings.modelProvider.connectionMode.teamPlanBadge"),
            teamPlanFallbackLabel: format("settings.modelProvider.connectionMode.teamPlan"),
          }),
    [format, view],
  );
  const providerName = useCallback(
    (providerId: string) =>
      view?.providers.find((provider) => provider.providerId === providerId)?.providerName ??
      undefined,
    [view],
  );

  const sessionModel = scope.sessionModel;
  const sessionModelName =
    sessionModel === undefined
      ? format("chat.toolCall.workflow.run.settings.model.sessionFallback")
      : formatProviderModelLabel(
          sessionModel.providerId,
          providerName(sessionModel.providerId),
          sessionModel.modelId,
        );
  const sessionBadge = format("chat.toolCall.workflow.run.settings.model.session");
  // Both fields are strings, so this item changes reference only when the copy really changes; the downstream model selector is a memo component.
  const sessionModelItem: ModelSelectGroupItem = useMemo(
    () => ({
      key: "workflow-settings:session-model",
      value: SESSION_MODEL_VALUE,
      name: sessionModelName,
      badgeLabel: sessionBadge,
    }),
    [sessionModelName, sessionBadge],
  );

  const describe = useCallback(
    (model: WorkflowRunSettingsModel): WorkflowSettingsModelFace => {
      const value =
        model.kind === "session"
          ? SESSION_MODEL_VALUE
          : encodeCustomModelValue(model.providerId, model.modelId);
      const listed = groups.some((group) => group.items.some((item) => item.value === value));
      // The list loaded but this model cannot be found: it has been deleted or disabled. Downstream waits for the user to pick another - carrying it over would only make the agent return
      // model_unavailable (the same failure as the tool's "carried-over model is no longer available", said before the click).
      const unavailable = model.kind === "model" && view !== null && groups.length > 0 && !listed;
      const canonical = workflowRunSettingsModelCanonical(model);
      const triggerLabel =
        model.kind === "session" || canonical === undefined
          ? sessionModelName
          : describeWorkflowSubagentModel(canonical, {
              formatMessage: intl.formatMessage.bind(intl),
              providerName,
            }).name;
      const thoughtOption =
        model.kind === "model" && view !== null && !unavailable
          ? resolveModelThoughtOption({
              modelSelectionView: view,
              providerId: model.providerId,
              modelId: model.modelId,
              ...(model.level === undefined ? {} : { currentValue: model.level }),
            })
          : null;
      return { value, triggerLabel, unavailable, thoughtOption };
    },
    [groups, intl, providerName, sessionModelName, view],
  );

  /** A menu item selected → the new model choice. Changing model takes its default thinking level in the registry; the same model keeps the current level. */
  const pick = useCallback(
    (value: string, current: WorkflowRunSettingsModel): WorkflowRunSettingsModel => {
      if (value === SESSION_MODEL_VALUE) return { kind: "session" };
      const picked = parseModelPickerValue(value);
      const same =
        current.kind === "model" &&
        current.providerId === picked.providerId &&
        current.modelId === picked.modelId;
      const level = same
        ? current.level
        : view === null
          ? undefined
          : completeNewModelSelection(view, picked)?.options?.reasoningLevel;
      return {
        kind: "model",
        providerId: picked.providerId,
        modelId: picked.modelId,
        ...(level === undefined ? {} : { level }),
      };
    },
    [view],
  );

  return {
    /** The list is not loaded yet (fields are disabled until it loads). */
    loading: view === null,
    /** The list loaded but has no model at all: the model cell falls back to one sentence. */
    noCatalog: view !== null && groups.length === 0,
    groups,
    providerName,
    sessionBadge,
    sessionModelItem,
    sessionModelName,
    describe,
    pick,
  };
}
