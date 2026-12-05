/* eslint-disable max-lines -- tool display */
import {
  useCallback,
  useMemo,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import {
  sparkProviderRuntimeHeadersErrorCode,
  type SparkApiRetryStatus,
  type SparkConfigOption,
  type SparkConfigSelectValue,
  type SparkProvider,
} from "@spark/shared";
import {
  TID_CHAT_MODE_SELECT_ITEM,
  TID_CHAT_MODE_SELECT_TRIGGER,
  TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM,
  TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER,
  testId,
} from "@spark/shared/test-ids";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import {
  isCoarseTouchDevice,
  shouldRestoreChatInputFocusAfterPickerClose,
} from "@/lib/pickerFocus.js";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import {
  ChevronDownIcon,
  HandIcon,
  NotepadText,
  ShieldAlertIcon,
  ShieldCheckIcon,
  type LucideIcon,
} from "lucide-react";
import {
  SPARK_MODE_OPTION_DESCRIPTION_IDS,
  SPARK_MODE_OPTION_LABEL_IDS,
} from "./display-help.js";
import { RollingToolbarLabel } from "@/chat-input-toolbar/RollingToolbarLabel.js";

export {
  ChatContextUsage,
  getContextCompressionCommand,
  getRenderableTaskUsage,
} from "@/chat-input-toolbar/contextUsage.js";

type ConfigSelectTriggerSize = ComponentProps<typeof SelectTrigger>["size"];
type ConfigSelectTriggerVariant = ComponentProps<
  typeof SelectTrigger
>["variant"];

/** Radix Select may emit empty or otherwise unrendered values when the controlled value races child registration; throwing them straight up would mistake a
 * system event for a user choice (e.g. the Automations edit page gets marked as having unsaved changes just by opening details).
 * The user can only click a rendered option, so selection callbacks outside the value domain are dropped. */
export function isConfigSelectValueInOptions(
  option: SparkConfigOption,
  value: string,
): boolean {
  return option.options?.some((entry) => String(entry.value) === value) ?? false;
}

const HIGH_PERMISSION_MODE_VALUES = new Set([
  "bypassPermissions",
  "full-access",
  // Bugfix: Agent 0.0.44 renamed the old full-access mode id to agent-full-access.
  // The high-privilege visual warning must follow the protocol id, or after the user selects full access the toolbar no longer shows the warning state.
  "agent-full-access",
  "yolo",
]);

function getConfigSelectTriggerTestId(
  option: SparkConfigOption,
): string | undefined {
  if (option.category === "thought_level") {
    return TID_CHAT_THOUGHT_LEVEL_SELECT_TRIGGER;
  }
  // The mode picker's e2e anchor (used by the v4 switchCollaborationMode chain assertions).
  if (option.category === "mode") {
    return TID_CHAT_MODE_SELECT_TRIGGER;
  }

  return undefined;
}

function getConfigSelectItemTestId(
  option: SparkConfigOption,
  entry: SparkConfigSelectValue,
): string | undefined {
  if (option.category === "thought_level") {
    return testId(TID_CHAT_THOUGHT_LEVEL_SELECT_ITEM, entry.value);
  }
  if (option.category === "mode") {
    return testId(TID_CHAT_MODE_SELECT_ITEM, entry.value);
  }

  return undefined;
}

export function buildModelSearchText({
  itemName,
}: {
  itemName: string;
}): string {
  // Bugfix: the requirement asks model search to match only the "display name", no longer hitting group names/model values.
  // Here only the display name is returned uniformly, keeping the search scope narrow and stable.
  return itemName.trim();
}

export function matchesModelDisplayNameSearch(
  modelDisplayName: string,
  searchText: string,
): boolean {
  const normalizedSearchText = searchText.trim().toLocaleLowerCase();
  if (normalizedSearchText.length === 0) {
    return true;
  }

  // Bugfix: case-insensitive matching everywhere, avoiding misses when the user's casing differs from the display name.
  return modelDisplayName
    .trim()
    .toLocaleLowerCase()
    .includes(normalizedSearchText);
}

export function ChatApiRetryStatus({
  apiRetry,
  intl,
  locale,
}: {
  apiRetry: SparkApiRetryStatus | null;
  intl: ReturnType<typeof useSparkIntl>["intl"];
  locale: string;
}) {
  const retryLabel = useMemo(() => {
    if (!apiRetry) {
      return null;
    }

    // The current Spark Agent only pushes a retryDelayMs snapshot at one moment; it does not count down every second.
    // Continuing to render that value as "retrying in X seconds" would give users the illusion of a stuck countdown.
    // Here it converges to a stable retry-state text, showing only which retry attempt this is.
    const formatter = new Intl.NumberFormat(locale);
    return intl.formatMessage(
      {
        id:
          apiRetry.error === sparkProviderRuntimeHeadersErrorCode.configNetwork
            ? "chat.configReadRetryStatus"
            : "chat.apiRetryStatus",
      },
      {
        attempt: formatter.format(apiRetry.attempt),
        maxRetries: formatter.format(apiRetry.maxRetries),
      },
    );
  }, [apiRetry, intl, locale]);

  if (!apiRetry || !retryLabel) {
    return null;
  }

  // Spark: hover shows the HTTP status and the provider's own message (when there is one),
  // so a stuck "Reconnecting..." can be diagnosed without opening logs.
  const retryDetail =
    apiRetry.error && apiRetry.error !== "Model retry scheduled" ? ` · ${apiRetry.error}` : "";
  const retryTitle =
    apiRetry.errorStatus == null
      ? `${retryLabel}${retryDetail}`
      : `${retryLabel} · HTTP ${apiRetry.errorStatus}${retryDetail}`;

  return (
    <span
      className="inline-flex h-7 items-center whitespace-nowrap px-1 text-ui-base"
      title={retryTitle}
    >
      {/* Style fix reason: Retry must keep the font size, shimmer rhythm and low-opacity motion trough of ToolCall/Thinking,
      but as a secondary run state it should not use the same pure black/white peak; here only the peak is lowered to the secondary text color. */}
      <span className="animated-gradient-text animated-gradient-text-subtle font-medium">
        {retryLabel}
      </span>
    </span>
  );
}

export function getModeOptionDisplayLabel(
  intl: ReturnType<typeof useSparkIntl>["intl"],
  provider: SparkProvider | undefined,
  entry: Pick<SparkConfigSelectValue, "name" | "value">,
): string {
  const labelMessageId = getModeOptionLabelMessageId(provider, entry);
  if (!labelMessageId) {
    return entry.name;
  }

  return intl.formatMessage({ id: labelMessageId });
}

export function getModeOptionLabelMessageId(
  provider: SparkProvider | undefined,
  entry: Pick<SparkConfigSelectValue, "value">,
): string | null {
  if (!provider) {
    return null;
  }

  return SPARK_MODE_OPTION_LABEL_IDS[provider]?.[entry.value] ?? null;
}

export function getModeOptionDescriptionMessageId(
  provider: SparkProvider | undefined,
  entry: Pick<SparkConfigSelectValue, "value">,
): string | null {
  if (!provider) {
    return null;
  }

  return SPARK_MODE_OPTION_DESCRIPTION_IDS[provider]?.[entry.value] ?? null;
}

export function getConfigOptionEntryLabel(
  intl: ReturnType<typeof useSparkIntl>["intl"],
  provider: SparkProvider | undefined,
  option: SparkConfigOption,
  entry: SparkConfigSelectValue,
): string {
  if (option.category === "mode") {
    return getModeOptionDisplayLabel(intl, provider, entry);
  }

  return entry.name;
}

export function getConfigOptionEntryDescription(
  intl: ReturnType<typeof useSparkIntl>["intl"],
  provider: SparkProvider | undefined,
  option: SparkConfigOption,
  entry: SparkConfigSelectValue,
): string | undefined {
  if (option.category !== "mode") {
    return entry.description;
  }

  const descriptionMessageId = getModeOptionDescriptionMessageId(
    provider,
    entry,
  );
  if (descriptionMessageId) {
    return intl.formatMessage({ id: descriptionMessageId });
  }

  return entry.description;
}

export function isHighPermissionModeValue(value: unknown): boolean {
  return typeof value === "string" && HIGH_PERMISSION_MODE_VALUES.has(value);
}

export function resolveModeOptionIcon(value: unknown): LucideIcon {
  if (isHighPermissionModeValue(value)) {
    return ShieldAlertIcon;
  }

  // Bugfix: build gets localized as "default mode" and, like default, should use the regular confirm icon.
  if (typeof value === "string" && /^(default|build)$/i.test(value))
    return HandIcon;
  if (typeof value === "string" && value.toLocaleLowerCase() === "plan")
    return NotepadText;

  if (
    typeof value === "string" &&
    /^(auto|acceptEdits|agent|autoEdit|dontAsk|edit|guarded)$/i.test(value)
  ) {
    return ShieldCheckIcon;
  }

  return HandIcon;
}

export function ConfigSelect({
  option,
  onValueChange,
  open,
  onOpenChange,
  disabled,
  tooltipTitle,
  shortcutLabel,
  triggerRef,
  triggerClassName,
  indicatorClassName,
  triggerVariant = "ghost",
  triggerSize = "lg",
  leadingIcon: LeadingIcon,
  labelVisibilityClassName = "hidden @xl/composer:inline-flex",
  provider,
  restoreFocusSelector = '[data-testid="chat-input"]',
}: {
  option: SparkConfigOption;
  onValueChange: (value: string) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  disabled?: boolean;
  tooltipTitle: string;
  shortcutLabel?: string;
  triggerRef?: RefObject<HTMLSpanElement | null>;
  triggerClassName?: string;
  indicatorClassName?: string;
  triggerVariant?: ConfigSelectTriggerVariant;
  triggerSize?: ConfigSelectTriggerSize;
  leadingIcon?: LucideIcon;
  labelVisibilityClassName?: string;
  provider?: SparkProvider;
  restoreFocusSelector?: string | null;
}) {
  const { intl } = useSparkIntl();

  // Note: handleContentKeyDown must be called before the early return.
  // Previously `if (option.type !== "select" ...) return null` sat before the useCallback,
  // so when option switched between select/non-select (or the options array went from empty to non-empty),
  // this component's render ran a different hook count than last time, and React threw
  // "Rendered fewer hooks than expected", crashing the toolbar area.
  // Fix: the early return moved below all hooks, keeping the hook call order stable.
  const handleContentKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Tab") {
        return;
      }

      const highlightedItem =
        event.currentTarget.querySelector<HTMLElement>(
          '[data-slot="select-item"][data-highlighted]',
        ) ??
        event.currentTarget.querySelector<HTMLElement>(
          '[data-slot="select-item"][data-state="checked"]',
        ) ??
        event.currentTarget.querySelector<HTMLElement>(
          '[data-slot="select-item"]',
        );

    if (!highlightedItem) {
      return;
    }

      event.preventDefault();
      highlightedItem.click();
    },
    [],
  );

  // The early return must come after all hooks (see the comment above for the crash cause)
  if (option.type !== "select" || !option.options?.length) {
    return null;
  }

  const shouldUseToolbarFloatingSelect =
    option.category === "mode" || option.category === "thought_level";
  const shouldShowHighPermissionModeIcon =
    option.category === "mode" &&
    isHighPermissionModeValue(option.currentValue);
  const ResolvedLeadingIcon =
    option.category === "mode"
      ? resolveModeOptionIcon(option.currentValue)
      : LeadingIcon;
  const resolvedTriggerClassName = cn(
    triggerClassName,
    shouldShowHighPermissionModeIcon &&
      // A high-privilege mode must keep the warning text color in the toolbar persistently, keeping users from overlooking the current risk level.
      // The icon only swaps to shield-alert; the color state stays on the trigger uniformly, so hover/expanded states do not flash back to the default color.
      "text-warning hover:text-warning aria-expanded:text-warning",
    // Guarded and YOLO are visually distinguished; the icon inherits light blue and does not fall back to the default color on hover/expand either.
    option.category === "mode" &&
      option.currentValue === "guarded" &&
      "text-icon-blue hover:text-icon-blue aria-expanded:text-icon-blue",
  );
  const resolvedLeadingIconClassName = cn(
    "pointer-events-none size-4 text-current",
    shouldShowHighPermissionModeIcon && "text-warning",
  );

  const selectContentProps = shouldUseToolbarFloatingSelect
    ? {
        // If the mode / thought_level menus at the chat toolbar's bottom kept the default item-aligned,
        // the trigger's proximity to the window's bottom edge would compress the visible height, making the expand direction and the visible area inconsistent.
        // Here both uniformly switch to popper expanding upward, converging to a consistent 4px gap, keeping the two menus behaving alike.
        position: "popper" as const,
        side: "top" as const,
        align: "start" as const,
        sideOffset: 4,
        collisionPadding: 8,
        className: option.category === "mode" ? "w-64" : undefined,
      }
    : undefined;
  const triggerTestId = getConfigSelectTriggerTestId(option);
  const currentEntry = option.options.find(
    (entry) => entry.value === option.currentValue,
  );
  const currentValueLabel = currentEntry
    ? getConfigOptionEntryLabel(intl, provider, option, currentEntry)
    : option.category === "mode"
      // Hiding an old mode candidate must not lose its echo text; only the current value is translated, without adding it back to the selectable list.
      ? getModeOptionDisplayLabel(intl, provider, {
          value: String(option.currentValue ?? ""),
          name: String(option.currentValue ?? ""),
        })
    : String(option.currentValue ?? "");
  const thoughtLevelTextClassName =
    option.category === "thought_level" ? "first-letter:uppercase" : undefined;

  return (
    <Select
      open={open}
      onOpenChange={onOpenChange}
      value={String(option.currentValue)}
      onValueChange={(value) => {
        // See isConfigSelectValueInOptions: out-of-domain callbacks come from a Radix internal race, not a user choice.
        if (!isConfigSelectValueInOptions(option, value)) {
          logger.warn("[ConfigSelect] Ignored a selection callback outside the value range", {
            category: option.category,
            value,
          });
          return;
        }
        onValueChange(value);
      }}
      disabled={disabled}
    >
      <ControlHintTooltip
        title={tooltipTitle}
        shortcut={shortcutLabel}
        triggerRef={triggerRef}
      >
        <SelectTrigger
          variant={triggerVariant}
          size={triggerSize}
          className={resolvedTriggerClassName}
          indicator={
            <ChevronDownIcon
              className={cn(
                "pointer-events-none size-3.5 text-foreground-subtle",
                indicatorClassName,
              )}
            />
          }
          aria-label={tooltipTitle}
          data-testid={triggerTestId}
        >
          {ResolvedLeadingIcon ? (
            <ResolvedLeadingIcon className={resolvedLeadingIconClassName} />
          ) : null}
          <span className={labelVisibilityClassName}>
            {/* Bugfix: the mode menu item is now composite content of "icon + title + description".
            If Radix kept auto-filling from ItemText, the trigger would stuff the description into the button too. */}
            {option.category === "mode" ? (
              <RollingToolbarLabel label={currentValueLabel} />
            ) : (
              <SelectValue>
                <span className={thoughtLevelTextClassName}>
                  {currentValueLabel}
                </span>
              </SelectValue>
            )}
          </span>
        </SelectTrigger>
      </ControlHintTooltip>
      <SelectContent
        {...selectContentProps}
        onKeyDown={handleContentKeyDown}
        onCloseAutoFocus={(event) => {
          if (!restoreFocusSelector) {
            // The Automations permission picker has no chat input box to restore; previously an unconditional
            // preventDefault would also eat Radix's default "refocus the trigger", and keyboard focus
            // fell to body after the menu closed. On null, keep the default behavior, letting focus return to the trigger.
            return;
          }
          event.preventDefault();
          if (
            !shouldRestoreChatInputFocusAfterPickerClose({
              isCoarseTouchDevice: isCoarseTouchDevice(),
            })
          ) {
            return;
          }
          // Bugfix: when ConfigSelect is reused by the Bot dialog, closing the menu must not force focus into the chat input box.
          const input =
            document.querySelector<HTMLElement>(restoreFocusSelector);
          logger.debug("[ConfigSelect] picker focus handoff", {
            category: option.category,
            restoreFocusSelector,
            targetFound: Boolean(input),
          });
          input?.focus();
        }}
      >
        {option.category === "mode"
          ? option.options.map((entry) => {
              const ModeIcon = resolveModeOptionIcon(entry.value);
              const optionLabel = getConfigOptionEntryLabel(
                intl,
                provider,
                option,
                entry,
              );
              const optionDescription = getConfigOptionEntryDescription(
                intl,
                provider,
                option,
                entry,
              );

              return (
                <SelectItem
                  key={entry.value}
                  value={entry.value}
                  className="min-h-13 items-start gap-3 py-2 pl-2 pr-8"
                  data-testid={getConfigSelectItemTestId(option, entry)}
                >
                  <span className="flex min-w-0 items-start gap-3">
                    <ModeIcon className="mt-0.5 size-4.5 shrink-0 text-foreground" />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="truncate text-ui-base/relaxed text-foreground">
                        {optionLabel}
                      </span>
                      {optionDescription?.trim() ? (
                        <span className="line-clamp-2 text-ui-sm/relaxed text-foreground-subtle whitespace-nowrap">
                          {optionDescription}
                        </span>
                      ) : null}
                    </span>
                  </span>
                </SelectItem>
              );
            })
          : option.options.map((entry) => (
              <SelectItem
                key={entry.value}
                value={entry.value}
                data-testid={getConfigSelectItemTestId(option, entry)}
              >
                <span className={thoughtLevelTextClassName}>
                  {getConfigOptionEntryLabel(intl, provider, option, entry)}
                </span>
              </SelectItem>
            ))}
      </SelectContent>
    </Select>
  );
}
