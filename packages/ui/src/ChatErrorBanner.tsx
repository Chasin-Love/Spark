import { resolveRequestSecurityErrorMessageId } from "@/request-security-edition/errors.js";
import { getRemoteConnectionFailureCode } from "@/lib/remoteWorkspaceServiceError.js";
import { formatRemoteConnectionError } from "@/lib/remoteConnectionPresentation.js";
import { CodingPlanEntryButton } from "@/settings/CodingPlanEntryButton.js";
import { VENDOR_UI_ENABLED } from "@/vendorUiSwitch.js";
/**
 * ChatErrorBanner - the error hint component
 *
 * Shows errors in the Spark Agent chain, with a traceId for troubleshooting.
 */
import { useState } from "react";
import {
  MEDIA_BUDGET_CURRENT_ATTACHMENT_TOO_LARGE_ERROR_CODE,
  MEDIA_BUDGET_CURRENT_IMAGE_TOO_LARGE_ERROR_CODE,
  MEDIA_BUDGET_CURRENT_VIDEO_TOO_LARGE_ERROR_CODE,
} from "@spark/shared";
import {
  TID_CHAT_ERROR_DETAILS_BUTTON,
  TID_CHAT_ERROR_BANNER,
  TID_CHAT_ERROR_HOOK_ICON,
} from "@spark/shared/test-ids";
import { AnchorIcon, InfoIcon, RocketIcon, SettingsIcon, X } from "lucide-react";
import { useSparkIntl } from "./i18n/IntlProvider.js";
import type { IntlInstance } from "./i18n/IntlProvider.js";
import { Button } from "./components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./components/ui/dialog.js";
import { cn } from "./components/lib/utils.js";
import { toast } from "./components/ui/toast.js";
import { useFeedbackStore } from "@/feedback/feedbackStore.js";
import { getProviderBusinessErrorMessageId } from "@/lib/providerBusinessError.js";
import { buildErrorFeedbackDescription } from "@/lib/errorFeedbackDraft.js";
import {
  isSuspiciousEmptyModelResultMessage,
  resolveOffPeakTicketExpiredBusinessCode,
  resolveRequestVerificationBusinessCode,
} from "@/lib/providerBusinessError.js";
import type { SparkUiError } from "@/lib/zcodeUiError.js";

const HISTORICAL_MODEL_UNAVAILABLE_MESSAGES = [
  "The model used by this earlier task is no longer available",
  "The model used by this historical task is no longer available",
];

const LOCALIZED_ERROR_CODES = new Set([
  "TASK_OWNED_BY_OTHER_HOST",
  "STALE_TASK_OWNER_COMMAND",
  "NO_ACTIVE_TASK_OWNER",
  "OWNER_COMMAND_FAILED",
  MEDIA_BUDGET_CURRENT_ATTACHMENT_TOO_LARGE_ERROR_CODE,
  MEDIA_BUDGET_CURRENT_IMAGE_TOO_LARGE_ERROR_CODE,
  MEDIA_BUDGET_CURRENT_VIDEO_TOO_LARGE_ERROR_CODE,
  // The service layer's error message is a cross-process fallback and cannot be the final UI language source.
  // A historical task's unavailable model must be localized by stable code, avoiding Chinese hints in an English UI.
  "SPARK_RUNTIME_MODEL_UNAVAILABLE",
  "SPARK_BIGMODEL_TEAM_PLAN_MEMBER_REQUIRED",
]);

const MODEL_CONFIG_MISSING_CODES = new Set([
  "model_config_missing",
  "MODEL_CONFIG_MISSING",
  "ModelConfigMissing",
]);

// Directory error codes from Core's modeling phase (paths not going through pre-send admission, like sub-agents and target continuation, still produce them).
// Bug root cause: after the trial plan expired, the Provider was delisted, and this kind of TurnError used to show the Registry's internal copy
// "Provider Registry 中不存在 Provider: account:bigmodel-start-plan" verbatim to the user.
// By stable code, reuse the localized copy "the current model is no longer available, please choose again" - internal implementation no longer leaks.
const MODEL_NOT_IN_REGISTRY_CODES = new Set(["provider_not_found", "model_not_found"]);

/** Whether the projected error is just Core's expression of the fact "the session model is not in the Registry". */
export function isModelNotInRegistryError(error: Pick<SparkUiError, "code">): boolean {
  return Boolean(error.code && MODEL_NOT_IN_REGISTRY_CODES.has(error.code));
}

function isModelConfigMissingError(error: Pick<SparkUiError, "code" | "message">): boolean {
  // Bugfix: on desktop, when the registry is empty before sending, the agent falls back to CLI config and throws Model config is missing.
  // The real reason is "no model is currently available"; the CLI config path must not be exposed to desktop users directly.
  // Recognize only by structured code here, avoiding a misjudgment when a wrapper error like UNKNOWN/SEND_FAILED happens to carry
  // the same text in its readable message, and taking the copy/feedback diagnostic entries down with it.
  return Boolean(error.code && MODEL_CONFIG_MISSING_CODES.has(error.code));
}

function parseClaudeUnknownCommandMessage(message: string): {
  command: string;
  args?: string;
} | null {
  const match = message.match(/Claude Code 未知命令\s+(\S+?)(?:（参数：([^）]+)）)?。/u);
  if (!match?.[1]) {
    return null;
  }

  return {
    command: match[1],
    ...(match[2]?.trim() ? { args: match[2].trim() } : {}),
  };
}

/**
 * The wording target of the missing-model banner. A remote workspace's model catalog comes from the remote Registry, but a locally saved config
 * is auto-provisioned to the remote, so only the wording differs - the config/upgrade action always points local.
 */
export type ChatErrorBannerModelConfigTarget = "local" | "remote";

export function resolveChatErrorBannerDisplayMessage(
  error: SparkUiError,
  intl: IntlInstance,
  modelConfigTarget: ChatErrorBannerModelConfigTarget = "local",
): string {
  const remoteCode = getRemoteConnectionFailureCode(error);
  if (remoteCode)
    return formatRemoteConnectionError({
      fallback: error.message,
      reasonCode: remoteCode,
      formatMessage: intl.formatMessage,
    });
  if (isModelConfigMissingError(error)) {
    return intl.formatMessage({
      id:
        modelConfigTarget === "remote"
          ? "chat.error.remoteNoAvailableModel"
          : "chat.error.noAvailableModel",
    });
  }

  if (error.code === "CLAUDE_UNKNOWN_COMMAND") {
    const parsed = parseClaudeUnknownCommandMessage(error.message);
    if (!parsed) {
      return error.message;
    }

    // Bugfix: the service layer still persists Chinese fallback copy for historical-snapshot compatibility; the UI needs to re-localize
    // by stable code, or an English UI would mix in Chinese error hints.
    return parsed.args
      ? intl.formatMessage(
          { id: "zcode.error.CLAUDE_UNKNOWN_COMMAND_WITH_ARGS" },
          { command: parsed.command, args: parsed.args },
        )
      : intl.formatMessage(
          { id: "zcode.error.CLAUDE_UNKNOWN_COMMAND" },
          { command: parsed.command },
        );
  }

  const requestSecurityMessageId = resolveRequestSecurityErrorMessageId(error);
  if (requestSecurityMessageId) return intl.formatMessage({ id: requestSecurityMessageId });

  const providerBusinessCode =
    resolveRequestVerificationBusinessCode(error.code, error.message) ??
    resolveOffPeakTicketExpiredBusinessCode(error.code, error.message) ??
    error.code;
  const providerBusinessMessageId = getProviderBusinessErrorMessageId(providerBusinessCode);
  if (providerBusinessMessageId) {
    return intl.formatMessage({ id: providerBusinessMessageId });
  }

  if (isSuspiciousEmptyModelResultMessage(error.message)) {
    return intl.formatMessage({ id: "zcode.error.modelSuspiciousEmpty" });
  }

  if (isModelNotInRegistryError(error)) {
    return intl.formatMessage({ id: "zcode.error.SPARK_RUNTIME_MODEL_UNAVAILABLE" });
  }

  return error.code && LOCALIZED_ERROR_CODES.has(error.code)
    ? intl.formatMessage({ id: `zcode.error.${error.code}` })
    : error.message;
}

export function shouldSuppressChatErrorBanner(
  error: Pick<SparkUiError, "code" | "message">,
): boolean {
  // Only model-unavailable hints left over from historical restores are hidden; current send/draft errors must show,
  // or after the registry removes a model the user would see "the request never returned" with no actionable feedback.
  return Boolean(
    error.code === "SPARK_RUNTIME_MODEL_UNAVAILABLE" &&
    HISTORICAL_MODEL_UNAVAILABLE_MESSAGES.some((message) => error.message.includes(message)),
  );
}

export function ChatErrorBanner({
  error,
  onRetry,
  retryLabel,
  retryDisabled,
  onDismiss,
  onOpenModelSettings,
  onOpenUpgrade,
  modelConfigTarget = "local",
  onReconnect,
  remoteKind,
}: {
  error: SparkUiError;
  onReconnect?: () => void;
  remoteKind?: string;
  onRetry?: () => void;
  retryLabel?: string;
  retryDisabled?: boolean;
  onDismiss?: () => void;
  onOpenModelSettings?: () => void;
  onOpenUpgrade?: () => void;
  modelConfigTarget?: ChatErrorBannerModelConfigTarget;
}) {
  const { intl } = useSparkIntl();
  const openFeedbackSubmit = useFeedbackStore((state) => state.openSubmit);
  const [detailsDialogOpen, setDetailsDialogOpen] = useState(false);
  const actionButtonClassName = "shrink-0";
  const requestConfigError = Boolean(resolveRequestSecurityErrorMessageId(error));
  const iconButtonClassName = "shrink-0";
  const localizedErrorMessage = resolveChatErrorBannerDisplayMessage(
    error,
    intl,
    modelConfigTarget,
  );
  const remoteConnectionFailure = Boolean(getRemoteConnectionFailureCode(error));
  const modelConfigMissing = isModelConfigMissingError(error);
  const hookBlocked = error.code === "fault.runtime.hookBlocked";
  if (shouldSuppressChatErrorBanner(error)) {
    return null;
  }

  const handleOpenFeedback = async () => {
    openFeedbackSubmit({
      title: localizedErrorMessage.slice(0, 80),
      type: "bug",
      module: remoteConnectionFailure
        ? remoteKind === "ssh"
          ? "SSH连接失败"
          : remoteKind === "wsl"
            ? "WSL连接失败"
            : "其它"
        : "模型调用报错",
      severity: "P2-中",
      includeLogs: false,
      description: buildErrorFeedbackDescription({
        message: localizedErrorMessage,
        detail: error.detail,
        traceId: error.traceId,
        formatMessage: (id: string, values?: Record<string, string>) =>
          intl.formatMessage({ id }, values),
      }),
      screenshots: [],
    });
    toast(intl.formatMessage({ id: "chat.error.feedbackOpened" }));
  };

  const handleCopyError = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      toast(
        intl.formatMessage({ id: "chat.error.copyFailed" }, { error: "clipboard-unavailable" }),
      );
      return;
    }

    try {
      // The error banner used to copy only the TraceID, leaving development without full context.
      // Here summary, TraceID and details are copied together, letting the user forward the complete error info in one click.
      await navigator.clipboard.writeText(
        buildErrorCopyText({
          message: localizedErrorMessage,
          detail: error.detail,
          traceId: error.traceId,
          formatMessage: (id: string, values?: Record<string, string>) =>
            intl.formatMessage({ id }, values),
        }),
      );
      toast(intl.formatMessage({ id: "chat.error.copyFull.copied" }));
    } catch (copyError) {
      toast(
        intl.formatMessage(
          { id: "chat.error.copyFailed" },
          {
            error: copyError instanceof Error ? copyError.message : String(copyError),
          },
        ),
      );
    }
  };

  return (
    <div className="flex w-full justify-center">
      <div
        data-testid={TID_CHAT_ERROR_BANNER}
        data-error-code={error.code}
        className={cn(
          "w-full flex flex-wrap items-center gap-2 rounded-xl bg-surface backdrop-blur-md border-[0.5px] border-border py-2 pl-3 pr-2",
        )}
      >
        {/* Config recovery needs a complete, actionable message; if the phone banner shares a row with the button, the body text would shrink to an ellipsis. */}
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2 text-ui-base text-foreground",
            requestConfigError && "basis-full",
          )}
        >
          {hookBlocked ? (
            <AnchorIcon
              aria-hidden="true"
              className="size-4 shrink-0"
              data-testid={TID_CHAT_ERROR_HOOK_ICON}
            />
          ) : (
            <InfoIcon aria-hidden="true" className="size-4 shrink-0" />
          )}
          <div
            className={cn(
              "min-w-0 font-medium",
              requestConfigError ? "whitespace-normal break-words" : "truncate",
            )}
          >
            {localizedErrorMessage}
          </div>
        </div>

        {modelConfigMissing ? (
          <>
            {onOpenUpgrade && VENDOR_UI_ENABLED ? (
              <CodingPlanEntryButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={onOpenUpgrade}
                className={cn(actionButtonClassName, "gap-1.5")}
                aria-label={intl.formatMessage({
                  id: "chat.quota.action.upgrade",
                })}
              >
                <RocketIcon className="size-3.5" />
                {intl.formatMessage({ id: "chat.quota.action.upgrade" })}
              </CodingPlanEntryButton>
            ) : null}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={onOpenModelSettings}
              className={cn(actionButtonClassName, "gap-1.5")}
              aria-label={intl.formatMessage({ id: "chat.error.setModels" })}
            >
              <SettingsIcon className="size-3.5" />
              {intl.formatMessage({ id: "chat.error.setModels" })}
            </Button>
          </>
        ) : null}

        {!modelConfigMissing && error.detail ? (
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className={actionButtonClassName}
              data-testid={TID_CHAT_ERROR_DETAILS_BUTTON}
              onClick={() => {
                // Details used to expand inline in the banner; a long error would stretch the message area directly and make chat scroll jump.
                // As a dialog, the banner keeps a one-line summary, and the detailed content is viewed in a separate overlay - more stable structure and interaction.
                setDetailsDialogOpen(true);
              }}
            >
              {intl.formatMessage({ id: "chat.error.expandDetails" })}
            </Button>
            <Dialog open={detailsDialogOpen} onOpenChange={setDetailsDialogOpen}>
              <DialogContent className="max-w-2xl">
                <DialogHeader>
                  <DialogTitle className="whitespace-pre-wrap">{localizedErrorMessage}</DialogTitle>
                  <DialogDescription>
                    {intl.formatMessage({ id: "chat.error.expandDetails" })}
                  </DialogDescription>
                </DialogHeader>
                <pre className="max-h-[60vh] overflow-auto rounded-xl border border-border bg-surface px-3 py-2 text-ui-base whitespace-pre-wrap text-foreground-subtle">
                  {error.detail}
                </pre>
              </DialogContent>
            </Dialog>
          </>
        ) : null}

        {!modelConfigMissing ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              void handleCopyError();
            }}
            className={actionButtonClassName}
            aria-label={intl.formatMessage({ id: "chat.error.copyFull" })}
          >
            {intl.formatMessage({ id: "chat.error.copyFull" })}
          </Button>
        ) : null}

        {/* Bugfix: the error banner is itself an abnormal state and must not go through the Popper/Slot state chain of the Radix Tooltip again.
            It is changed to a plain Button here, to avoid a Maximum update depth loop when an error such as no available model triggers the banner. */}
        {!modelConfigMissing ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              void handleOpenFeedback();
            }}
            // ChatErrorBanner used to mix in native buttons, so button styling, focus and disabled states all bypassed the design system.
            // With everything unified into the Button component, all action buttons in the error banner keep one interaction and theme behavior.
            className={cn(actionButtonClassName)}
            aria-label={intl.formatMessage({ id: "chat.error.feedback" })}
            title={error.traceId}
          >
            {intl.formatMessage({ id: "chat.error.feedback" })}
          </Button>
        ) : null}

        {remoteConnectionFailure && onReconnect ? (
          <Button variant="secondary" size="sm" onClick={onReconnect}>
            {intl.formatMessage({ id: "remote.conversation.reconnect" })}
          </Button>
        ) : null}
        {!remoteConnectionFailure && !modelConfigMissing && onRetry ? (
          <Button variant="secondary" size="sm" onClick={onRetry} disabled={retryDisabled}>
            {retryLabel ?? intl.formatMessage({ id: "chat.error.retry" })}
          </Button>
        ) : null}

        {onDismiss ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onDismiss}
            className={cn(iconButtonClassName)}
            title={intl.formatMessage({ id: "chat.error.dismiss" })}
            aria-label={intl.formatMessage({ id: "chat.error.dismiss" })}
          >
            <X className="size-4" />
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function buildErrorCopyText({
  message,
  detail,
  traceId,
  formatMessage,
}: {
  message: string;
  detail?: string;
  traceId?: string;
  formatMessage: (id: string, values?: Record<string, string>) => string;
}) {
  return [
    formatMessage("feedback.submit.template.section.copyErrorHeading"),
    "",
    formatMessage("feedback.submit.template.section.errorSummary"),
    message,
    "",
    traceId ? formatMessage("feedback.submit.template.section.errorTraceId", { traceId }) : null,
    detail
      ? ["", formatMessage("feedback.submit.template.section.errorDetail"), detail].join("\n")
      : null,
  ]
    .filter((line): line is string => line != null)
    .join("\n");
}
