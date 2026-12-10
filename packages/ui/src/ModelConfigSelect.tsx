/* eslint-disable max-lines -- The model menu maintains the trigger, model items, the provider-family connection submenu and focus restore together; splitting would raise controlled-Dropdown state sync cost. */
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { Portal } from "radix-ui";
import * as RovingFocusGroup from "@radix-ui/react-roving-focus";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import type { ProviderConfigObject } from "@spark/provider";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select.js";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip.js";
import {
  AlertCircle,
  CheckIcon,
  ChevronDownIcon,
  LoaderCircle,
  PackageIcon,
  XIcon,
} from "lucide-react";
import {
  TID_CHAT_MODEL_GUIDE,
  TID_CHAT_MODEL_GUIDE_DISMISS,
  TID_CHAT_MODEL_SELECT_GROUP,
  TID_CHAT_MODEL_SELECT_ITEM,
  TID_CHAT_MODEL_SELECT_TRIGGER,
  testId,
} from "@spark/shared/test-ids";
import {
  isCoarseTouchDevice,
  shouldRestoreChatInputFocusAfterPickerClose,
} from "@/lib/pickerFocus.js";
import { ComposerTriggerTransition } from "@/chat-input-toolbar/ComposerTriggerTransition.js";
import { RollingToolbarLabel } from "@/chat-input-toolbar/RollingToolbarLabel.js";
import {
  ComposerModelMenu,
  ComposerThoughtIndicator,
  isGlmHighspeedModel,
  type ComposerModelOptions,
} from "@/chat-input-toolbar/ComposerModelMenu.js";
import { ModelInputCapabilityBadge } from "@/components/ModelInputCapabilityBadge.js";

export interface ModelSelectGroupItem {
  key: string;
  value: string;
  name: string;
  /** Full model address for hover when `name` is the shortened display form. */
  title?: string;
  badgeLabel?: string;
  supportsVisionInput?: boolean;
}

export interface ModelSelectConnectionOption {
  key: string;
  label: string;
  badgeLabel?: string;
  value: string;
  providerId: string;
  familyId: string;
  mode: "oauth" | "apiKey";
  disabled?: boolean;
}

export interface ModelSelectGroup {
  key: string;
  label: string;
  labelBadge?: string;
  logo?: ProviderConfigObject["logo"];
  directItems?: boolean;
  selectedOptionKey?: string;
  connectionOptions?: ModelSelectConnectionOption[];
  items: ModelSelectGroupItem[];
}

export interface ModelSelectFooterAction {
  key: string;
  label: string;
  selected?: boolean;
  onSelect?: () => void;
}

const EMPTY_MODEL_SELECT_FOOTER_ACTIONS: readonly ModelSelectFooterAction[] = [];
export const MODEL_CONFIG_SELECT_BADGE_CLASS_NAME =
  "shrink-0 rounded-full bg-surface px-1 py-px text-ui-xs font-medium leading-normal text-foreground-subtle";

export function shouldShowModelProviderLevel(modelGroups: readonly ModelSelectGroup[]): boolean {
  return modelGroups.length > 0;
}

function isFamilyConnectionGroup(
  group: Pick<ModelSelectGroup, "connectionOptions" | "key" | "labelBadge">,
): boolean {
  return (
    group.key.startsWith("family:") ||
    Boolean(group.labelBadge?.trim()) ||
    (group.connectionOptions?.length ?? 0) > 0
  );
}

export function shouldRenderModelGroupSeparator(
  previousGroup: Pick<ModelSelectGroup, "connectionOptions" | "key" | "labelBadge"> | undefined,
  currentGroup: Pick<ModelSelectGroup, "connectionOptions" | "key" | "labelBadge">,
): boolean {
  if (!previousGroup) {
    return false;
  }
  return isFamilyConnectionGroup(previousGroup) || isFamilyConnectionGroup(currentGroup);
}

export function isModelSelectGroupSelected(
  group: Pick<ModelSelectGroup, "items">,
  normalizedValue: string,
): boolean {
  return group.items.some((item) => item.value === normalizedValue);
}

export function getModelTriggerLabelClassName({
  labelVisibilityClassName,
  triggerLabelClassName,
}: {
  labelVisibilityClassName: string | undefined;
  triggerLabelClassName?: string;
}): string {
  if (triggerLabelClassName?.trim()) {
    return triggerLabelClassName;
  }

  return cn("min-w-0 text-left", labelVisibilityClassName);
}

/** A one-shot guide bubble anchored on the model button (like the hint after a server-side rule switches the draft model). */
export interface ModelConfigSelectGuide {
  message: string;
  dismissLabel: string;
  /** Called when the bubble truly shows; not called while hidden, and the caller records "hinted" by it. */
  onShown: () => void;
  onDismiss: () => void;
}

interface ModelConfigSelectProps {
  /** The Composer merged entry; other use sites keep the original model selection interaction. */
  composerOptions?: ComposerModelOptions;
  modelGroups: readonly ModelSelectGroup[];
  normalizedValue: string;
  triggerLabel: string;
  triggerLabelPrefix?: string;
  triggerLabelValue?: string;
  triggerLabelPrefixClassName?: string;
  showManageModelsAction: boolean;
  lockReasonMessage: string;
  isItemLocked: (candidateValue: string) => boolean;
  onValueChange: (value: string) => void;
  onConnectionValueChange?: (option: ModelSelectConnectionOption) => void;
  disabled?: boolean;
  tooltipTitle?: string;
  /** The guide bubble; opening the menu, clicking its close button or pressing a pointer outside it ends it. */
  guide?: ModelConfigSelectGuide | null;
  shortcutLabel?: string;
  triggerRef?: RefObject<HTMLSpanElement | null>;
  /** When passed, the caller coordinates the menu uniformly; omitted, the component keeps its original internal open state. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  openRequestKey?: number;
  pendingLabel?: string | null;
  pending?: boolean;
  labelVisibilityClassName?: string;
  indicatorClassName?: string;
  triggerClassName?: string;
  triggerIconClassName?: string;
  triggerIcon?: ReactNode;
  triggerLabelClassName?: string;
  triggerTestId?: string;
  formatTriggerLabel?: (label: string) => string;
  /** When false, show the first group as a flat model list with no provider layer. */
  showProviderLevel?: boolean;
  /** Override the provider's second-level model menu style; by default it extends with content and keeps a min width. */
  providerSubmenuClassName?: string;
  footerActions?: readonly ModelSelectFooterAction[];
  manageModelsLabel?: string;
  onManageModels?: () => void;
  focusSelectorOnClose?: string | null;
  contentSide?: "top" | "bottom" | "left" | "right";
  contentAlign?: "start" | "center" | "end";
  /**
   * A single-choice item above all groups (separated from them by a line). The workflow "Configure" popover uses it to put "Session model" first;
   * absent by default.
   */
  leadingItems?: readonly ModelSelectGroupItem[];
  /** The small badge after the label in the trigger (like "Session model", "Unavailable"); absent by default. */
  triggerBadge?: ReactNode;
}

export const ModelConfigSelect = memo(function ModelConfigSelectComponent({
  composerOptions,
  modelGroups,
  normalizedValue,
  triggerLabel,
  triggerLabelPrefix,
  triggerLabelValue,
  triggerLabelPrefixClassName,
  showManageModelsAction,
  lockReasonMessage,
  isItemLocked,
  onValueChange,
  onConnectionValueChange,
  disabled,
  tooltipTitle,
  guide = null,
  shortcutLabel,
  triggerRef,
  open: controlledOpen,
  onOpenChange,
  openRequestKey = 0,
  pendingLabel,
  pending,
  labelVisibilityClassName = "hidden @xl/composer:inline-flex",
  indicatorClassName,
  triggerClassName,
  triggerIconClassName = "hidden",
  triggerIcon,
  triggerLabelClassName: customTriggerLabelClassName,
  triggerTestId = TID_CHAT_MODEL_SELECT_TRIGGER,
  formatTriggerLabel,
  showProviderLevel,
  providerSubmenuClassName,
  footerActions = EMPTY_MODEL_SELECT_FOOTER_ACTIONS,
  manageModelsLabel,
  onManageModels,
  focusSelectorOnClose = '[data-testid="chat-input"]',
  contentSide = "top",
  contentAlign = "start",
  leadingItems,
  triggerBadge,
}: ModelConfigSelectProps) {
  const presentation = useRef({ composerOptions, modelGroups, normalizedValue, triggerLabel });
  if (
    composerOptions?.providerMenu?.pending &&
    presentation.current.composerOptions?.providerMenu
  ) {
    // Reason: the account refresh and the draft resolution arrive separately, and mixing new options with the old selected value would collapse the menu and show "-".
    // During loading only the display freezes; callbacks and pending/error still come from the current owner, not affecting submitted facts.
    const previous = presentation.current;
    composerOptions = {
      ...previous.composerOptions!,
      onValueChange: composerOptions.onValueChange,
      providerMenu: {
        ...composerOptions.providerMenu,
        groups: previous.composerOptions!.providerMenu!.groups,
        selectedKey: previous.composerOptions!.providerMenu!.selectedKey,
      },
    };
    modelGroups = previous.modelGroups;
    normalizedValue = previous.normalizedValue;
    triggerLabel = previous.triggerLabel;
  } else presentation.current = { composerOptions, modelGroups, normalizedValue, triggerLabel };
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [expandedWidth, setExpandedWidth] = useState<number | null>(null);
  const hasSelectedModel = Boolean(normalizedValue.trim());
  const showSelectionLabel = Boolean(composerOptions && open && hasSelectedModel);
  // No model selected does not mean thinking levels are missing; the empty state must not show dashes, green bars or a Tooltip's fake levels.
  const selectedThoughtLabel = hasSelectedModel
    ? composerOptions?.levels.find((level) => level.value === composerOptions.value)?.label
    : undefined;
  const lastOpenRequestKeyRef = useRef(openRequestKey);
  const hasSelectableModel = modelGroups.length > 0;
  // The off-peak task whitelist has only one layer of model values; forcing the provider layer whenever a group exists would
  // leave the flat-model branch below permanently unreachable and unable to reuse the New Task model selector.
  const shouldShowProviderLevel = showProviderLevel ?? shouldShowModelProviderLevel(modelGroups);
  // Model names and upstream placeholder values may be case-sensitive, and forcing uppercase would turn `<synthetic>` into a non-original `<SYNTHETIC>`.
  const triggerDisplayLabel = triggerLabel;
  const renderedTriggerDisplayLabel =
    formatTriggerLabel?.(triggerDisplayLabel) ?? triggerDisplayLabel;
  const renderedPendingLabel =
    pendingLabel && formatTriggerLabel ? formatTriggerLabel(pendingLabel) : pendingLabel;
  const currentTriggerLabel =
    pending && renderedPendingLabel ? renderedPendingLabel : renderedTriggerDisplayLabel;
  const currentTriggerTitle = pending && pendingLabel ? pendingLabel : triggerDisplayLabel;
  const triggerLabelClassName = getModelTriggerLabelClassName({
    labelVisibilityClassName,
    triggerLabelClassName: customTriggerLabelClassName,
  });

  const handlePopoverOpenChange = useCallback(
    (nextOpen: boolean) => {
      // Measure the real button before opening; do not measure placeholder content after the copy is swapped.
      if (nextOpen && composerOptions && buttonRef.current)
        setExpandedWidth(buttonRef.current.getBoundingClientRect().width);
      else if (!nextOpen) setExpandedWidth(null);
      if (controlledOpen === undefined) {
        setUncontrolledOpen(nextOpen);
      }
      onOpenChange?.(nextOpen);
    },
    [controlledOpen, onOpenChange, composerOptions],
  );

  // The bubble does not show while the menu is open; any open way (click, keyboard, shortcut) counts as the user having seen it and ends the bubble.
  const guideOpen = guide !== null && !open;
  const guideRef = useRef(guide);
  guideRef.current = guide;
  useEffect(() => {
    if (open) guideRef.current?.onDismiss();
  }, [open]);
  useEffect(() => {
    if (!guideOpen) return;
    guideRef.current?.onShown();
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target;
      // The button itself goes to the menu open flow; the close button inside the bubble handles itself.
      if (!(target instanceof Node) || buttonRef.current?.contains(target)) return;
      const element = target instanceof Element ? target : target.parentElement;
      if (element?.closest("[data-model-guide]")) return;
      guideRef.current?.onDismiss();
    };
    document.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () => document.removeEventListener("pointerdown", handleOutsidePointerDown, true);
  }, [guideOpen]);

  useEffect(() => {
    if (openRequestKey <= 0 || openRequestKey === lastOpenRequestKeyRef.current) {
      return;
    }
    lastOpenRequestKeyRef.current = openRequestKey;

    if (disabled) {
      return;
    }

    // The model selection popover is a controlled component; shortcuts cannot rely on simulating a click.
    // When Tooltip/Dropdown's multiple asChild layers merge refs, click may not find the real trigger; here the menu state is opened directly.
    handlePopoverOpenChange(true);
    triggerRef?.current?.focus();
  }, [disabled, handlePopoverOpenChange, openRequestKey, triggerRef]);

  const handleModelValueChange = useCallback(
    (nextValue: string) => {
      onValueChange(nextValue);
    },
    [onValueChange],
  );

  const triggerAriaLabel = useMemo(() => {
    return pending && pendingLabel ? pendingLabel : (tooltipTitle ?? currentTriggerTitle);
  }, [currentTriggerTitle, pending, pendingLabel, tooltipTitle]);

  const renderModelItem = useCallback(
    (item: ModelSelectGroupItem) => {
      const itemLocked = isItemLocked(item.value);
      const itemSelected = item.value === normalizedValue;
      // React's key cannot ride along a props spread, or dev would warn in the CDP console.
      const itemKey = item.key;
      const commonProps = {
        // While the panel is kept, options must be disabled, avoiding clicks with an ACK in flight being silently dropped by the upper barrier.
        disabled: Boolean(pending),
        "data-model-option-locked": itemLocked ? "true" : undefined,
        "data-model-option-selected": itemSelected ? "true" : undefined,
        "data-testid": testId(TID_CHAT_MODEL_SELECT_ITEM, item.value),
        "data-checked": itemSelected ? "true" : undefined,
      } as const;
      const content = (
        <>
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
            <span className="min-w-0 truncate" title={item.title ?? item.name}>
              {item.name}
            </span>
            {item.badgeLabel ? (
              <span className={MODEL_CONFIG_SELECT_BADGE_CLASS_NAME}>{item.badgeLabel}</span>
            ) : null}
            {item.supportsVisionInput ? <ModelInputCapabilityBadge /> : null}
          </span>
          {itemLocked ? (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    className="inline-flex size-4 items-center justify-center rounded-full text-foreground-subtlest hover:text-foreground-subtle"
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                    }}
                    onPointerDown={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                    }}
                  >
                    <AlertCircle className="size-4" />
                  </span>
                </TooltipTrigger>
                <TooltipContent side="right" align="center" sideOffset={6}>
                  {lockReasonMessage}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ) : null}
          {itemLocked && itemSelected ? (
            <CheckIcon className="size-4 text-foreground-subtle" />
          ) : null}
        </>
      );

      if (composerOptions) {
        return (
          <RovingFocusGroup.Item
            key={itemKey}
            asChild
            active={itemSelected}
            focusable={!pending && !itemLocked}
          >
            <button
              {...commonProps}
              type="button"
              role="option"
              aria-selected={itemSelected}
              aria-disabled={itemLocked || Boolean(pending)}
              className={cn(
                "relative flex w-full min-h-8 items-center gap-2 rounded-md py-1.5 pl-2 pr-8 text-left text-ui-base outline-none hover:bg-menu-hover focus-visible:bg-menu-hover disabled:pointer-events-none",
                itemLocked && "cursor-not-allowed text-foreground-subtlest",
              )}
              onClick={() => {
                if (!itemLocked && !pending) handleModelValueChange(item.value);
              }}
            >
              {content}
              {itemSelected && !itemLocked ? (
                <CheckIcon
                  aria-hidden="true"
                  className="absolute right-2 size-4 text-foreground-subtle"
                />
              ) : null}
            </button>
          </RovingFocusGroup.Item>
        );
      }

      if (itemLocked) {
        return (
          <DropdownMenuItem
            key={itemKey}
            {...commonProps}
            className="min-h-8 cursor-not-allowed gap-2 px-2 text-ui-base text-foreground-subtlest data-[highlighted]:text-foreground-subtlest"
            onSelect={(event) => event.preventDefault()}
          >
            {content}
          </DropdownMenuItem>
        );
      }

      return (
        <DropdownMenuRadioItem
          key={itemKey}
          {...commonProps}
          value={item.value}
          className="min-h-8 gap-2 pl-2 pr-8 text-ui-base"
          onSelect={() => {
            handleModelValueChange(item.value);
            handlePopoverOpenChange(false);
          }}
        >
          {content}
        </DropdownMenuRadioItem>
      );
    },
    [
      composerOptions,
      handleModelValueChange,
      handlePopoverOpenChange,
      isItemLocked,
      lockReasonMessage,
      normalizedValue,
      pending,
    ],
  );

  const renderModelItems = useCallback(
    (items: readonly ModelSelectGroupItem[]) =>
      composerOptions ? (
        <RovingFocusGroup.Root asChild orientation="vertical" loop>
          <div role="listbox" aria-label={composerOptions.modelsLabel}>
            {items.map((item) => renderModelItem(item))}
          </div>
        </RovingFocusGroup.Root>
      ) : (
        <DropdownMenuRadioGroup value={normalizedValue}>
          {items.map((item) => renderModelItem(item))}
        </DropdownMenuRadioGroup>
      ),
    [composerOptions, normalizedValue, renderModelItem],
  );

  const renderGroupLabel = useCallback(
    (group: ModelSelectGroup, options: { mutedLabel?: boolean } = {}) => (
      <span className="min-w-0 flex-1 items-center gap-1.5 text-left inline-flex">
        <span
          className={cn(
            "min-w-0 whitespace-normal break-words text-ui-base",
            options.mutedLabel && "text-foreground-subtle",
          )}
          title={group.label}
        >
          {group.label}
        </span>
        {group.labelBadge ? (
          <span className={MODEL_CONFIG_SELECT_BADGE_CLASS_NAME}>{group.labelBadge}</span>
        ) : null}
      </span>
    ),
    [],
  );

  const renderProviderConnectionHeader = useCallback(
    (group: ModelSelectGroup) => {
      const options = group.connectionOptions ?? [];
      if (options.length > 0) {
        const selectedOptionKey = group.selectedOptionKey ?? options[0]?.key;
        const selectedConnection =
          options.find((option) => option.key === selectedOptionKey) ?? options[0];
        return (
          <div className="flex min-h-8 items-center gap-2 px-2 py-1">
            <span
              className="min-w-0 flex-1 truncate text-left text-ui-sm font-medium text-foreground-subtlest"
              title={group.label}
            >
              {group.label}
            </span>
            <Select
              value={selectedOptionKey}
              onValueChange={(nextKey) => {
                const option = options.find((candidate) => candidate.key === nextKey);
                if (!option) {
                  return;
                }
                // After switching the connection method, keep the outer model menu so the user can keep choosing among refreshed models.
                onConnectionValueChange?.(option);
              }}
            >
              <SelectTrigger
                size="xs"
                variant="outline"
                className="min-w-0 shrink-0 gap-0.5 rounded-full pr-1.5 text-ui-sm text-foreground-subtle [&_svg]:size-3"
                data-testid={testId(TID_CHAT_MODEL_SELECT_GROUP, group.key)}
                data-model-provider-key={group.key}
                onPointerDown={(event) => event.stopPropagation()}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <span className="max-w-28 truncate">
                  {selectedConnection?.badgeLabel ?? selectedConnection?.label ?? group.label}
                </span>
              </SelectTrigger>
              <SelectContent
                align="end"
                position="popper"
                className="w-max min-w-40 max-w-72"
                onCloseAutoFocus={(event) => event.preventDefault()}
              >
                {options.map((option) => (
                  <SelectItem
                    key={option.key}
                    value={option.key}
                    data-model-connection-option={option.key}
                  >
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        );
      }

      return null;
    },
    [onConnectionValueChange],
  );

  const renderedFooterActions = useMemo<ModelSelectFooterAction[]>(() => {
    const actions = [...footerActions];
    if (!composerOptions && showManageModelsAction && manageModelsLabel) {
      actions.push({
        key: "manage-models",
        label: manageModelsLabel,
        onSelect: onManageModels,
      });
    }
    return actions;
  }, [composerOptions, footerActions, manageModelsLabel, onManageModels, showManageModelsAction]);

  const highspeed = isGlmHighspeedModel(
    modelGroups.flatMap((group) => group.items).find((item) => item.value === normalizedValue)
      ?.name ?? "",
  );
  const triggerContents = showSelectionLabel ? (
    <>
      <span
        data-composer-open-label
        className="absolute inset-x-1.5 truncate text-center text-foreground-subtle group-data-[composer-model-icon=true]/toolbar:hidden"
      >
        {composerOptions!.selectModelLabel}
      </span>
      <span
        data-composer-open-icon
        aria-hidden="true"
        className="hidden size-4 shrink-0 items-center text-foreground-subtle group-data-[composer-model-icon=true]/toolbar:inline-flex"
      >
        {triggerIcon ?? <PackageIcon className="size-4" />}
      </span>
      <span
        data-composer-open-thought
        className="hidden group-data-[composer-model-icon=true]/toolbar:inline-flex"
      >
        <ComposerThoughtIndicator options={composerOptions!} highspeed={highspeed} />
      </span>
    </>
  ) : (
    <>
      {triggerIcon ?? (
        <PackageIcon
          className={cn("pointer-events-none size-4 shrink-0 text-current", triggerIconClassName)}
          aria-hidden="true"
        />
      )}
      <span className={triggerLabelClassName} title={currentTriggerTitle}>
        <RollingToolbarLabel
          label={currentTriggerLabel}
          prefix={pending ? undefined : triggerLabelPrefix}
          prefixClassName={triggerLabelPrefixClassName}
          value={pending ? undefined : triggerLabelValue}
        />
      </span>
      {composerOptions && hasSelectedModel ? (
        <ComposerThoughtIndicator options={composerOptions} highspeed={highspeed} />
      ) : null}
      {triggerBadge}
      {pending ? (
        <LoaderCircle className="pointer-events-none size-3.5 animate-spin text-foreground" />
      ) : null}
      {!pending && (
        <ChevronDownIcon
          className={cn(
            "pointer-events-none size-3.5 text-foreground-subtle",
            indicatorClassName,
            composerOptions && "group-data-[composer-compact=true]/combined:hidden",
          )}
        />
      )}
    </>
  );

  // Search and the slider are independent form controls; Dropdown's hover focus and typeahead would interrupt input, so Composer uses a Popover.
  const PickerRoot = composerOptions ? Popover : DropdownMenu;
  const PickerTrigger = composerOptions ? PopoverTrigger : DropdownMenuTrigger;
  const PickerContent = composerOptions ? PopoverContent : DropdownMenuContent;
  const modelTrigger = (
    <PickerTrigger asChild>
      <Button
        ref={buttonRef}
        style={
          showSelectionLabel
            ? ({
                // Width-locking only stabilizes the open-state copy; the icon state must release width, or it would still squeeze other entries after resize.
                "--composer-model-open-width": `max(${expandedWidth ?? 0}px, 8rem)`,
              } as CSSProperties)
            : undefined
        }
        type="button"
        variant="ghost"
        size="default"
        disabled={disabled}
        data-chat-toolbar-popover-trigger="true"
        data-testid={triggerTestId}
        data-model-current-value={normalizedValue}
        aria-label={
          selectedThoughtLabel ? `${triggerAriaLabel} ${selectedThoughtLabel}` : triggerAriaLabel
        }
        data-composer-combined-model={composerOptions ? "true" : undefined}
        data-composer-collapse-priority={composerOptions ? "3" : undefined}
        className={cn(
          "w-fit justify-between gap-1 rounded-lg pl-2 pr-1.5 text-ui-base whitespace-nowrap",
          triggerClassName,
          composerOptions && "group/combined relative",
          showSelectionLabel &&
            "px-2 w-(--composer-model-open-width) min-w-32 max-w-(--composer-model-open-width) group-data-[composer-model-icon=true]/toolbar:w-auto group-data-[composer-model-icon=true]/toolbar:min-w-0 group-data-[composer-model-icon=true]/toolbar:max-w-none",
          composerOptions &&
            !hasSelectedModel &&
            "text-foreground-subtle hover:text-foreground-subtle aria-expanded:text-foreground-subtle",
        )}
      >
        {composerOptions ? (
          <ComposerTriggerTransition open={showSelectionLabel}>
            {triggerContents}
          </ComposerTriggerTransition>
        ) : (
          triggerContents
        )}
      </Button>
    </PickerTrigger>
  );

  return (
    <PickerRoot open={open} onOpenChange={handlePopoverOpenChange} modal>
      {tooltipTitle || guideOpen ? (
        // The guide bubble reuses the hover hint's Tooltip; with hover copy present, switching the bubble does not rebuild the trigger and the menu anchor stays stable.
        <ControlHintTooltip
          // The merged entry's Tooltip should hint the action, not repeat the button's existing model and level.
          title={
            guideOpen && guide ? (
              <ModelGuideContent guide={guide} />
            ) : (
              (composerOptions?.selectModelLabel ?? tooltipTitle)
            )
          }
          shortcut={guideOpen ? undefined : shortcutLabel}
          triggerRef={triggerRef}
          // With the menu open, the Tooltip must no longer be topmost; otherwise Escape closes only the hint while the menu still locks the pointer.
          open={open ? false : guideOpen ? true : undefined}
          // The guide bubble is wider than the button: centering would cross the input's right edge and stick to the screen edge on phones. Align its right edge to the button instead,
          // expand toward the input's inside, stay at least 8px from the viewport, cap width at available space, and wrap long copy inside the bubble.
          align={guideOpen ? "end" : undefined}
          collisionPadding={guideOpen ? 8 : undefined}
          className={
            guideOpen
              ? "max-w-[min(28rem,var(--radix-tooltip-content-available-width))] bg-background py-0.5 pr-0.5 pl-2"
              : undefined
          }
        >
          {modelTrigger}
        </ControlHintTooltip>
      ) : (
        modelTrigger
      )}
      {open && composerOptions ? (
        <Portal.Root>
          {/* The plugin webview explicitly receives pointers and internal events do not bubble to the host; the transparent layer lets outside clicks go through the Radix close chain.
              The layer sits above plugins (10) and below the Composer (20) and floating windows (30), keeping the menu switching of the same toolbar. */}
          <div
            aria-hidden="true"
            className="fixed inset-0 z-[19] pointer-events-auto [app-region:no-drag]"
          />
        </Portal.Root>
      ) : null}
      {open ? (
        <PickerContent
          className={cn(
            composerOptions
              ? // Outer scrolling would carry the provider and Effort away; only the Models list shrinks, and window-drag hit areas are excluded.
                "w-72 max-h-(--radix-popover-content-available-height) gap-0 rounded-lg border-popover-border bg-menu p-1 text-foreground overflow-y-hidden [app-region:no-drag] [&>*:not([data-composer-model-list]):not([data-composer-provider-list])]:shrink-0"
              : shouldShowProviderLevel
                ? "w-max min-w-48 max-w-[calc(100vw-2rem)]"
                : "w-48 max-h-72 overflow-y-auto",
          )}
          data-testid={composerOptions ? "composer-model-panel" : undefined}
          aria-label={composerOptions?.selectModelLabel}
          {...(composerOptions
            ? {
                onOpenAutoFocus: (event: Event) => {
                  event.preventDefault();
                  (event.target as HTMLElement).focus();
                },
              }
            : {})}
          collisionPadding={composerOptions ? 12 : undefined}
          align={contentAlign}
          side={contentSide}
          onCloseAutoFocus={(event) => {
            if (!focusSelectorOnClose) {
              // Automations have no chat input to restore to; keep Radix's default behavior,
              // letting keyboard focus return to the trigger instead of falling to body after preventDefault.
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
            // The chat input's data-testid hangs on the contenteditable itself, not a parent.
            // Keep the same entry as the mode selector here, avoiding lost focus from not finding the input after the model popover closes.
            const input = document.querySelector<HTMLElement>(focusSelectorOnClose);
            input?.focus();
          }}
        >
          {leadingItems !== undefined && leadingItems.length > 0 ? (
            <>
              {renderModelItems(leadingItems)}
              {hasSelectableModel ? <DropdownMenuSeparator /> : null}
            </>
          ) : null}
          {composerOptions ? (
            <ComposerModelMenu
              groups={modelGroups}
              normalizedValue={normalizedValue}
              options={composerOptions}
              isItemLocked={isItemLocked}
              onSelectModel={handleModelValueChange}
              renderItems={renderModelItems}
              renderConnection={renderProviderConnectionHeader}
              providerFooter={
                showManageModelsAction && manageModelsLabel ? (
                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full min-h-8 justify-start gap-2 px-2"
                    data-model-footer-action="manage-models"
                    onClick={() => {
                      handlePopoverOpenChange(false);
                      onManageModels?.();
                    }}
                  >
                    {manageModelsLabel}
                  </Button>
                ) : null
              }
            />
          ) : hasSelectableModel && shouldShowProviderLevel ? (
            modelGroups.map((group, index) => {
              const groupSeparator = shouldRenderModelGroupSeparator(
                modelGroups[index - 1],
                group,
              ) ? (
                <DropdownMenuSeparator />
              ) : null;
              if (group.directItems) {
                return (
                  <Fragment key={group.key}>
                    {groupSeparator}
                    <div>
                      <DropdownMenuLabel
                        className="flex min-h-8 items-center px-2 py-1"
                        data-testid={testId(TID_CHAT_MODEL_SELECT_GROUP, group.key)}
                        data-model-provider-key={group.key}
                      >
                        {renderGroupLabel(group)}
                      </DropdownMenuLabel>
                      {renderProviderConnectionHeader(group)}
                      <DropdownMenuRadioGroup value={normalizedValue}>
                        {group.items.map((item) => renderModelItem(item))}
                      </DropdownMenuRadioGroup>
                    </div>
                  </Fragment>
                );
              }

              const groupSelected = isModelSelectGroupSelected(group, normalizedValue);
              return (
                <Fragment key={group.key}>
                  {groupSeparator}
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger
                      className="min-h-8"
                      data-testid={testId(TID_CHAT_MODEL_SELECT_GROUP, group.key)}
                      data-model-provider-key={group.key}
                      data-model-provider-selected={groupSelected ? "true" : undefined}
                    >
                      {renderGroupLabel(group)}
                      {groupSelected ? (
                        <CheckIcon className="size-4 text-foreground-subtle" />
                      ) : null}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent
                      className={cn(
                        "max-h-72 overflow-y-auto",
                        // A fixed width would truncate model names early; extend with content, and let available space beat the min width.
                        providerSubmenuClassName ??
                          "w-max min-w-[min(12rem,var(--radix-dropdown-menu-content-available-width))] max-w-(--radix-dropdown-menu-content-available-width)",
                      )}
                    >
                      {renderModelItems(group.items)}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </Fragment>
              );
            })
          ) : hasSelectableModel ? (
            renderModelItems(modelGroups[0]?.items ?? [])
          ) : null}
          {renderedFooterActions.length > 0 ? (
            <div className="sticky bottom-0 z-10 bg-menu after:absolute after:left-0 after:top-full after:h-1 after:w-full after:bg-menu after:content-['']">
              {hasSelectableModel ? <DropdownMenuSeparator /> : null}
              {renderedFooterActions.map((action) => (
                <DropdownMenuItem
                  key={action.key}
                  className="min-h-8 gap-2 px-2"
                  data-model-footer-action={action.key}
                  data-model-footer-action-selected={action.selected ? "true" : undefined}
                  onSelect={() => {
                    handlePopoverOpenChange(false);
                    action.onSelect?.();
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">{action.label}</span>
                  {action.selected ? <CheckIcon className="size-4 text-foreground-subtle" /> : null}
                </DropdownMenuItem>
              ))}
            </div>
          ) : null}
        </PickerContent>
      ) : null}
    </PickerRoot>
  );
});

function ModelGuideContent({ guide }: { guide: ModelConfigSelectGuide }) {
  return (
    <span
      role="status"
      className="flex min-w-0 items-start gap-1.5"
      data-model-guide
      data-testid={TID_CHAT_MODEL_GUIDE}
    >
      {/* The row height matches the close button: centered for a single line, and for multiple lines the close button stays at the right of the first line. */}
      <span className="min-w-0 break-words text-ui-sm/5">{guide.message}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="shrink-0 rounded-full text-foreground-subtle"
        aria-label={guide.dismissLabel}
        data-testid={TID_CHAT_MODEL_GUIDE_DISMISS}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          guide.onDismiss();
        }}
      >
        <XIcon aria-hidden="true" />
      </Button>
    </span>
  );
}
