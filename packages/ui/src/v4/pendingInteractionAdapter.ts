import type {
  SparkPermissionOption,
  SparkPermissionRequest,
  SparkPermissionResponse,
  SparkElicitationRequest,
} from "@spark/shared";
import {
  PERMISSION_FULL_ACCESS_OPTION_ID,
  type PendingInteraction,
  type PermissionRequestPayload,
  type UserInputRequestPayload,
} from "@spark/shared/forge-protocol-v4";

const LEGACY_PERMISSION_RULE_INPUT_KEYS = [
  "command",
  "url",
  "file_path",
  "path",
  "pattern",
] as const;

function permissionKindToResponse(
  kind: string,
  payload: PermissionRequestPayload,
): SparkPermissionResponse {
  if (kind === "deny" || kind === "rejectOnce" || kind === "rejectAlways") {
    return { decision: "deny" };
  }
  if (kind === "allowAlways") {
    const detail =
      typeof payload.detail === "object" && payload.detail !== null
        ? (payload.detail as Record<string, unknown>)
        : {};
    const ruleContent = LEGACY_PERMISSION_RULE_INPUT_KEYS.map((key) => detail[key]).find(
      (value): value is string => typeof value === "string" && value.trim().length > 0,
    );
    // An option in an old v4 snapshot has no response; if it fell back to allow only, the project-level authorization would
    // lose its persistent rule. The compatibility path produces only the original exact, and does not recompute the CLI's AST prefix in the UI.
    return {
      decision: "allow",
      permissionUpdates: [
        {
          behavior: "allow",
          rules: [
            {
              toolName: payload.toolName,
              ...(ruleContent ? { ruleContent } : {}),
            },
          ],
          type: "addRules",
        },
      ],
    };
  }
  return { decision: "allow" };
}

/** v4 permission payload -> the SparkPermissionRequest consumable by the old PermissionDialog. */
export function pendingPermissionToLegacyRequest(
  sessionId: string,
  interaction: PendingInteraction & { payload: PermissionRequestPayload },
): SparkPermissionRequest {
  const { payload } = interaction;
  // A dangerous request in autonomous mode still gives the old client two ordinary options; the new version presents the explicit switch action separately.
  const switchOption =
    payload.fullAccessOption ??
    (payload.modeSwitch === "fullAccessOnly"
      ? {
          optionId: PERMISSION_FULL_ACCESS_OPTION_ID,
          label: "Full access",
          kind: "custom" as const,
          response: { decision: "deny" as const },
        }
      : undefined);
  const advertisedOptions = switchOption ? [...payload.options, switchOption] : payload.options;
  const options: SparkPermissionOption[] = advertisedOptions.map((option) => ({
    optionId: option.optionId,
    kind: option.kind,
    name: option.label,
    response: option.response ?? permissionKindToResponse(option.kind, payload),
  }));

  return {
    type: "permission_request",
    taskId: sessionId,
    traceId: sessionId,
    requestId: interaction.interactionId,
    description: payload.summary,
    kind: payload.toolName,
    title: payload.toolName,
    options,
    ...(payload.freeText ? { freeText: true } : {}),
    // The subagent source of a V4 permission already exists in pendingInteraction,
    // and after the old adapter dropped it PermissionDialog could not show the source, so the user would think the main Agent was requesting the permission.
    ...(payload.origin ? { origin: payload.origin } : {}),
    // The confirmation preview self-reported by a tool goes through the independent display channel, and is not stuffed into raw/detail: the shape of detail is shared by all
    // tools' preview parsing, and changing one place would affect every permission popup.
    ...(payload.display ? { display: payload.display } : {}),
    raw: payload.detail ?? {
      toolCallId: payload.toolCallId,
      toolName: payload.toolName,
    },
  };
}

export interface V4UserInputViewModel {
  interactionId: string;
  prompt: string;
  freeText: boolean;
  sensitive?: boolean;
  options: ReadonlyArray<{ optionId: string; label: string }>;
}

export function pendingUserInputToViewModel(
  interaction: PendingInteraction & { payload: UserInputRequestPayload },
): V4UserInputViewModel {
  return {
    interactionId: interaction.interactionId,
    prompt: interaction.payload.prompt,
    freeText: interaction.payload.freeText,
    sensitive: interaction.payload.sensitive,
    options: interaction.payload.options ?? [],
  };
}

export function pendingUserInputToElicitationRequest(
  sessionId: string,
  interaction: PendingInteraction & { payload: UserInputRequestPayload },
): SparkElicitationRequest | null {
  const { payload } = interaction;
  if (!payload.questions || payload.questions.length === 0) {
    return null;
  }
  const firstQuestion = payload.questions[0];
  return {
    type: "elicitation_request",
    taskId: sessionId,
    traceId: payload.traceId ?? sessionId,
    requestId: interaction.interactionId,
    message: firstQuestion?.question ?? payload.prompt,
    header: firstQuestion?.header,
    options: firstQuestion?.options ?? [],
    ...(firstQuestion?.multiSelect ? { multiSelect: true } : {}),
    questions: payload.questions,
    ...(payload.currentQuestionIndex !== undefined
      ? { currentQuestionIndex: payload.currentQuestionIndex }
      : {}),
    ...(payload.answerDrafts ? { answerDrafts: payload.answerDrafts } : {}),
    ...(payload.origin ? { origin: payload.origin } : {}),
    schema: payload.schema ?? payload.input,
  };
}
