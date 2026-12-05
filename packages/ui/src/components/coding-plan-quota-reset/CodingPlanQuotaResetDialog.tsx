import type { UIEvent } from "react";
import { useEffect, useRef, useState } from "react";
import type { CodingPlanResetType } from "@spark/shared";
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { getContextQuotaMeterGridClass } from "@/chat-input-toolbar/contextQuotaMeterGrid.js";
import { burstCodingPlanQuotaResetConfetti } from "@/lib/codingPlanQuotaResetConfetti.js";

const SUCCESS_DISPLAY_MS = 600;
// The confirm page's "Reset" sits near the list row's "Reset", so rapid clicks would pass through; confirmation clicks are ignored for a while after switching to the confirm page.
const CONFIRM_ARM_DELAY_MS = 500;
const ROW_EXIT_MS = 820;

export interface CodingPlanQuotaResetDialogUsageItem {
  color: string;
  id: string;
  label: string;
  percentage: number | null;
  resetTime?: string;
  value: string;
}

export interface CodingPlanQuotaResetDialogResetItem {
  count: number;
  expiresAt: number | null;
  onReset: () => Promise<void>;
  processing?: boolean;
  resetType: CodingPlanResetType;
}

export interface CodingPlanQuotaResetDialogConfig {
  resetItems: CodingPlanQuotaResetDialogResetItem[];
  usageItems: CodingPlanQuotaResetDialogUsageItem[];
}

function getRemainingSeconds(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 1_000));
}

/**
 * Whether the row still holds a consumable opportunity; same criteria as hasUsableCodingPlanQuotaResetOpportunity,
 * except processing is not excluded - a row being consumed must keep showing its loading state.
 */
function isResetItemUsable(item: CodingPlanQuotaResetDialogResetItem, now: number): boolean {
  return item.count > 0 && item.expiresAt !== null && item.expiresAt > now;
}

export function formatCodingPlanQuotaResetCountdown(
  totalSeconds: number,
  formatMessage: (descriptor: { id: string }, values?: Record<string, string>) => string,
): string {
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const values = {
    days: String(days),
    hours: String(hours),
    minutes: String(minutes),
    seconds: String(seconds),
  };
  if (days > 0) {
    return hours > 0
      ? formatMessage({ id: "codingPlan.quotaReset.countdown.daysHours" }, values)
      : formatMessage({ id: "codingPlan.quotaReset.countdown.daysOnly" }, values);
  }
  if (hours > 0) {
    return minutes > 0
      ? formatMessage({ id: "codingPlan.quotaReset.countdown.hoursMinutes" }, values)
      : formatMessage({ id: "codingPlan.quotaReset.countdown.hoursOnly" }, values);
  }
  return formatMessage({ id: "codingPlan.quotaReset.countdown.minutesSeconds" }, values);
}

function readScrollMasks(viewport: HTMLDivElement) {
  return {
    bottom: viewport.scrollTop + viewport.clientHeight < viewport.scrollHeight - 1,
    top: viewport.scrollTop > 1,
  };
}

function resetTypeLabelId(resetType: CodingPlanResetType) {
  return resetType === "WEEK"
    ? "codingPlan.quotaReset.dialog.week"
    : "codingPlan.quotaReset.dialog.fiveHour";
}

function resetTypeAriaId(resetType: CodingPlanResetType) {
  return resetType === "WEEK"
    ? "codingPlan.quotaReset.resetAriaWeek"
    : "codingPlan.quotaReset.resetAria";
}

function confirmTitleId(resetType: CodingPlanResetType) {
  return resetType === "WEEK"
    ? "codingPlan.quotaReset.confirmTitleWeek"
    : "codingPlan.quotaReset.confirmTitle";
}

// The dialog usage-card ids are unified as fiveHour / weekly across the three entries; the confirm page uses them to fetch the current remaining quota for a before/after comparison.
function usageItemIdForResetType(resetType: CodingPlanResetType) {
  return resetType === "WEEK" ? "weekly" : "fiveHour";
}

function confirmTypeAriaId(resetType: CodingPlanResetType) {
  return resetType === "WEEK"
    ? "codingPlan.quotaReset.confirmAriaWeek"
    : "codingPlan.quotaReset.confirmAria";
}

export function CodingPlanQuotaResetDialog({
  config,
  open,
  onOpenChange,
}: {
  config: CodingPlanQuotaResetDialogConfig;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { intl, locale } = useSparkIntl();
  const [now, setNow] = useState(() => Date.now());
  // Bugfix: consumption is irrevocable, and a single click on "Reset" used to call /use directly - users burned opportunities by misclick (the weekly reset card especially).
  // Now clicking "Reset" first switches to a confirm page showing which opportunity will be spent and the quota change; only the second "Reset" click consumes;
  // going back, Esc, or closing the dialog consumes nothing.
  const [confirmingType, setConfirmingType] = useState<CodingPlanResetType | null>(null);
  const [resettingType, setResettingType] = useState<CodingPlanResetType | null>(null);
  const [successfulType, setSuccessfulType] = useState<CodingPlanResetType | null>(null);
  const [exitingType, setExitingType] = useState<CodingPlanResetType | null>(null);
  const [scrollMasks, setScrollMasks] = useState({ bottom: false, top: false });
  const resetListRef = useRef<HTMLDivElement>(null);
  const confirmArmedAtRef = useRef(0);
  // The confirm page replaced the list, so the success confetti must originate from the corresponding row's "Reset" button.
  const rowResetButtonRefs = useRef<Partial<Record<CodingPlanResetType, HTMLButtonElement | null>>>(
    {},
  );
  const timersRef = useRef<number[]>([]);
  const wasOpenRef = useRef(false);
  // When the success feedback ends, the row's fate must be decided by the latest config; the item in the delayed task is a stale snapshot from click time.
  const resetItemsRef = useRef(config.resetItems);

  useEffect(() => {
    resetItemsRef.current = config.resetItems;
  }, [config.resetItems]);

  useEffect(() => {
    if (open !== wasOpenRef.current) {
      // The success feedback collapses the row via a delayed task; if the user closes and reopens midway, the stale task would pollute the new dialog's state.
      for (const timer of timersRef.current) window.clearTimeout(timer);
      timersRef.current = [];
    }
    if (open && !wasOpenRef.current) {
      setConfirmingType(null);
      setResettingType(null);
      setSuccessfulType(null);
      setExitingType(null);
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [open]);

  useEffect(
    () => () => {
      for (const timer of timersRef.current) window.clearTimeout(timer);
    },
    [],
  );

  // Bugfix: the dialog used to keep its own local count of "cards consumed", a second data source against the entry's opportunity balance.
  // The completed state also zeroed the balance, so after consuming one card the remaining rows got an empty expiry and rendered as "expires in 0m 0s",
  // corrected only when reopening the dialog picked up the new status. Now completed faithfully carries the remaining opportunities, and count/expiry/visibility
  // are read only from config; rows mid-animation (click -> success -> collapse) are kept temporarily.
  const visibleResetItems = config.resetItems.filter(
    (item) =>
      isResetItemUsable(item, now) ||
      resettingType === item.resetType ||
      successfulType === item.resetType ||
      exitingType === item.resetType,
  );

  useEffect(() => {
    const viewport = resetListRef.current;
    if (viewport) setScrollMasks(readScrollMasks(viewport));
  }, [visibleResetItems.length]);

  const updateScrollMasks = (event: UIEvent<HTMLDivElement>) => {
    const next = readScrollMasks(event.currentTarget);
    setScrollMasks((current) =>
      current.top === next.top && current.bottom === next.bottom ? current : next,
    );
  };

  // When the opportunity expires during confirmation, is used up by another entry, or another entry starts consuming it (processing), the confirm page falls back to the list automatically,
  // and the list row shows the in-progress state; otherwise the confirm button stays clickable yet is silently ignored by resetLimit. This page's own confirmation clears the
  // confirmation type before entering processing, so it is unaffected by this check.
  const confirmingItem =
    confirmingType === null
      ? null
      : (visibleResetItems.find(
          (item) =>
            item.resetType === confirmingType && !item.processing && isResetItemUsable(item, now),
        ) ?? null);
  // Bugfix: when the target went stale, only confirmingItem was derived to null while confirmingType lingered, so when the same type of opportunity reappeared later
  // (the dialog kept mounted by another type), it would jump back to the old confirm page with the old entry time - one click consumed it.
  // On staleness the confirmation type is cleared too, returning to the list; re-entering the confirm page is only possible via the in-row "Reset", which records a fresh entry time.
  // State is adjusted during render rather than in an effect, avoiding a committed intermediate frame with the "lingering type".
  if (confirmingType !== null && confirmingItem === null) {
    setConfirmingType(null);
  }
  const confirmingUsage = confirmingItem
    ? config.usageItems.find(
        (usage) => usage.id === usageItemIdForResetType(confirmingItem.resetType),
      )
    : undefined;

  const resetLimit = async (item: CodingPlanQuotaResetDialogResetItem) => {
    if (resettingType !== null || item.processing) return;
    setConfirmingType(null);
    setResettingType(item.resetType);
    try {
      await item.onReset();
      setSuccessfulType(item.resetType);
      const origin = rowResetButtonRefs.current[item.resetType];
      if (origin) burstCodingPlanQuotaResetConfetti(origin);
      // When the success feedback ends, the latest config decides the row's fate: if the same type still has remaining opportunities, it stays put and becomes clickable again
      // (count and earliest expiry are carried by the completed state), otherwise the row collapses. onReset resolves only after the
      // status reconciliation write, so config already reads post-consumption values by then.
      const settleTimer = window.setTimeout(() => {
        const latest = resetItemsRef.current.find(
          (candidate) => candidate.resetType === item.resetType,
        );
        if (latest && isResetItemUsable(latest, Date.now())) {
          setResettingType(null);
          setSuccessfulType(null);
          return;
        }
        setExitingType(item.resetType);
        const removeTimer = window.setTimeout(() => {
          setResettingType(null);
          setSuccessfulType(null);
          setExitingType(null);
        }, ROW_EXIT_MS - SUCCESS_DISPLAY_MS);
        timersRef.current.push(removeTimer);
      }, SUCCESS_DISPLAY_MS);
      timersRef.current.push(settleTimer);
    } catch {
      // Failure reasons and toasts are handled uniformly by useCodingPlanQuotaResetUi; the dialog only restores the clickable state.
      setResettingType(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className="w-[min(480px,calc(100vw-2rem))] max-w-none gap-5"
        onEscapeKeyDown={(event) => {
          // On the confirm page, Esc only goes back to the list; it does not close the whole dialog.
          if (confirmingItem) {
            event.preventDefault();
            setConfirmingType(null);
          }
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5 pr-8">
          {confirmingItem ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="-ml-1.5"
              aria-label={intl.formatMessage({ id: "codingPlan.quotaReset.dialog.back" })}
              onClick={() => setConfirmingType(null)}
            >
              <ArrowLeftIcon className="size-4" aria-hidden="true" />
            </Button>
          ) : null}
          <DialogTitle className="min-w-0 truncate text-ui-lg font-medium text-foreground">
            {intl.formatMessage({
              id: confirmingItem
                ? confirmTitleId(confirmingItem.resetType)
                : "codingPlan.quotaReset.dialog.title",
            })}
          </DialogTitle>
        </div>

        {confirmingItem ? (
          <section className="flex flex-col gap-5 animate-in fade-in-0 duration-150 motion-reduce:animate-none">
            {confirmingUsage ? (
              <div className="rounded-lg bg-surface p-4">
                <div className="text-ui-sm text-foreground-subtle">{confirmingUsage.label}</div>
                <div className="mt-2 flex items-center gap-2 tabular-nums">
                  <span className="text-ui-lg font-semibold leading-none text-foreground-subtle">
                    {confirmingUsage.value}
                  </span>
                  <ArrowRightIcon className="size-4 text-foreground-subtlest" aria-hidden="true" />
                  <span className="text-ui-lg font-semibold leading-none text-foreground">
                    {new Intl.NumberFormat(locale, { style: "percent" }).format(1)}
                  </span>
                </div>
              </div>
            ) : null}
            {confirmingItem.expiresAt !== null ? (
              // The server's /use always consumes the earliest-expiring opportunity, so the expiry date is spelled out to show the user which one is being spent.
              <p className="text-ui-sm text-foreground-subtle">
                {intl.formatMessage(
                  { id: "codingPlan.quotaReset.dialog.confirmHint" },
                  {
                    date: new Intl.DateTimeFormat(locale, {
                      month: "long",
                      day: "numeric",
                    }).format(confirmingItem.expiresAt),
                  },
                )}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-label={intl.formatMessage({ id: "common.cancel" })}
                onClick={() => setConfirmingType(null)}
              >
                {intl.formatMessage({ id: "common.cancel" })}
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                aria-label={intl.formatMessage({ id: confirmTypeAriaId(confirmingItem.resetType) })}
                className="bg-success text-success-foreground hover:bg-success/80"
                onClick={() => {
                  if (Date.now() - confirmArmedAtRef.current < CONFIRM_ARM_DELAY_MS) return;
                  void resetLimit(confirmingItem);
                }}
              >
                {intl.formatMessage({ id: "codingPlan.quotaReset.confirm" })}
              </Button>
            </div>
          </section>
        ) : (
          <>
            <section
              aria-label={intl.formatMessage({ id: "codingPlan.quotaReset.dialog.remaining" })}
            >
              <div
                className={`grid gap-2 ${getContextQuotaMeterGridClass(config.usageItems.length)} max-sm:grid-cols-1`}
              >
                {config.usageItems.map((item) => (
                  <div key={item.id} className="min-w-0 rounded-lg bg-surface p-3">
                    <div className="truncate text-ui-sm text-foreground-subtle">{item.label}</div>
                    <div className="mt-2 flex min-w-0 items-baseline gap-1.5">
                      <span className="text-ui-lg font-semibold leading-none text-foreground">
                        {item.value}
                      </span>
                      {item.resetTime ? (
                        <span className="min-w-0 truncate text-ui-xs text-foreground-subtle">
                          {item.resetTime}
                        </span>
                      ) : null}
                    </div>
                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-background/50">
                      <div
                        className="h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none"
                        style={{
                          backgroundColor: item.color,
                          width: `${Math.max(0, Math.min(100, item.percentage ?? 0))}%`,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {visibleResetItems.length > 0 ? (
              <section
                aria-label={intl.formatMessage({ id: "codingPlan.quotaReset.dialog.resettable" })}
              >
                <div className="relative">
                  <div
                    ref={resetListRef}
                    className="max-h-[262px] overflow-y-auto overscroll-contain pr-1"
                    onScroll={updateScrollMasks}
                  >
                    {visibleResetItems.map((item) => {
                      const success = successfulType === item.resetType;
                      const isExiting = exitingType === item.resetType;
                      const effectiveProcessing =
                        item.processing || resettingType === item.resetType;
                      // One type can hold multiple opportunities, but the server's /use cannot target a specific one, so the entry only keeps
                      // the count and the earliest expiry (after one is consumed, the completed state carries the remaining count/expiry). With several,
                      // the count and "soonest" are called out explicitly, so users do not misread the earliest expiry as a shared deadline for all opportunities.
                      const hasMultipleOpportunities = item.count > 1;
                      return (
                        <div
                          key={item.resetType}
                          className={`grid min-w-0 transition-[grid-template-rows,opacity] duration-200 ease-out last:[&>div]:pb-0 motion-reduce:transition-none ${
                            isExiting
                              ? "pointer-events-none grid-rows-[0fr] opacity-0"
                              : "grid-rows-[1fr] opacity-100"
                          }`}
                        >
                          <div className="min-h-0 overflow-hidden pb-2">
                            <div className="flex min-w-0 items-center gap-3 rounded-lg bg-surface p-3 transition-colors hover:bg-surface-hover">
                              <div className="min-w-0 flex-1">
                                <div className="flex min-w-0 items-center gap-1.5">
                                  <span className="truncate text-ui-base text-foreground">
                                    {intl.formatMessage({ id: resetTypeLabelId(item.resetType) })}
                                  </span>
                                  {hasMultipleOpportunities ? (
                                    <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-interaction-confirmation-surface px-1.5 text-ui-sm text-interaction-confirmation-foreground">
                                      {intl.formatMessage(
                                        { id: "codingPlan.quotaReset.dialog.itemCount" },
                                        { count: item.count },
                                      )}
                                    </span>
                                  ) : null}
                                </div>
                                <div className="mt-0.5 truncate text-ui-sm text-foreground-subtle tabular-nums">
                                  {/* Bugfix: after the last one is redeemed the row is still playing the success/collapse animation, and there is no expiry time then;
                                it used to be treated as 0 seconds and rendered as "expires in 0 min 0 sec". A non-breaking space holds the place to keep the row height. */}
                                  {item.expiresAt === null
                                    ? "\u00a0"
                                    : intl.formatMessage(
                                        {
                                          id: hasMultipleOpportunities
                                            ? "codingPlan.quotaReset.dialog.expiresInSoonest"
                                            : "codingPlan.quotaReset.dialog.expiresIn",
                                        },
                                        {
                                          time: formatCodingPlanQuotaResetCountdown(
                                            getRemainingSeconds(item.expiresAt, now),
                                            intl.formatMessage,
                                          ),
                                        },
                                      )}
                                </div>
                              </div>
                              <Button
                                ref={(node) => {
                                  rowResetButtonRefs.current[item.resetType] = node;
                                }}
                                type="button"
                                variant="default"
                                size="sm"
                                aria-label={
                                  success
                                    ? intl.formatMessage({ id: "codingPlan.quotaReset.success" })
                                    : intl.formatMessage({ id: resetTypeAriaId(item.resetType) })
                                }
                                className="bg-success text-success-foreground hover:bg-success/80"
                                disabled={Boolean(
                                  success ||
                                  effectiveProcessing ||
                                  (resettingType !== null && resettingType !== item.resetType),
                                )}
                                onClick={() => {
                                  confirmArmedAtRef.current = Date.now();
                                  setConfirmingType(item.resetType);
                                }}
                              >
                                {success ? (
                                  <>
                                    <CheckIcon className="size-3.5" aria-hidden="true" />
                                    {intl.formatMessage({ id: "codingPlan.quotaReset.completed" })}
                                  </>
                                ) : effectiveProcessing ? (
                                  <LoaderCircle
                                    className="size-3.5 animate-spin motion-reduce:animate-none"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  intl.formatMessage({ id: "codingPlan.quotaReset.reset" })
                                )}
                              </Button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                  <div
                    aria-hidden="true"
                    className={`pointer-events-none absolute inset-x-0 top-0 z-10 h-8 bg-gradient-to-b from-popover to-transparent transition-opacity duration-150 ${
                      scrollMasks.top ? "opacity-100" : "opacity-0"
                    }`}
                  />
                  <div
                    aria-hidden="true"
                    className={`pointer-events-none absolute inset-x-0 bottom-0 z-10 h-8 bg-gradient-to-t from-popover to-transparent transition-opacity duration-150 ${
                      scrollMasks.bottom ? "opacity-100" : "opacity-0"
                    }`}
                  />
                </div>
              </section>
            ) : null}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
