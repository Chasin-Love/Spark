import type { UsageEntitlementSubscriptionDetail } from "@spark/shared";
import { LoaderCircle, RefreshCwIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

export function CodingPlanStatusMeta({
  renewTime,
  expireTime,
  extraAction,
  statusLabel,
  manageLabel,
  unlinkLabel,
  unlinkLoading,
  onManage,
  onUnlink,
}: {
  extraAction?: ReactNode;
  statusLabel?: ReactNode;
  renewTime?: string | null;
  expireTime?: string | null;
  manageLabel?: string | null;
  unlinkLabel?: string | null;
  unlinkLoading?: boolean;
  onManage?: () => void;
  onUnlink?: () => void;
}) {
  const { intl, locale } = useSparkIntl();
  const subscriptionTime = resolveCodingPlanSubscriptionTime({
    renewTime,
    expireTime,
  });
  const subscriptionTimeLabel = subscriptionTime
    ? intl.formatMessage(
        {
          id:
            subscriptionTime.kind === "renew"
              ? "settings.modelProvider.codingPlan.renewsAt"
              : "settings.modelProvider.codingPlan.expiresAt",
        },
        {
          date: formatCodingPlanSubscriptionDate(subscriptionTime.value, locale),
        },
      )
    : null;
  const hasMetaContent = Boolean(
    statusLabel ||
    subscriptionTimeLabel ||
    extraAction ||
    (manageLabel && onManage) ||
    (unlinkLabel && onUnlink),
  );
  const fallbackStatusLabel =
    statusLabel ??
    (hasMetaContent
      ? null
      : intl.formatMessage({
          id: "settings.modelProvider.codingPlan.status.purchased",
        }));

  return (
    <span className="flex flex-wrap items-center gap-1.5 text-ui-base text-foreground-subtle">
      {fallbackStatusLabel ? <span>{fallbackStatusLabel}</span> : null}
      {subscriptionTimeLabel ? <span>{subscriptionTimeLabel}</span> : null}
      <CodingPlanMetaSeparator visible={Boolean(subscriptionTimeLabel && extraAction)} />
      {extraAction}
      <CodingPlanMetaSeparator
        visible={Boolean((subscriptionTimeLabel || extraAction) && manageLabel)}
      />
      {manageLabel && onManage ? (
        <CodingPlanMetaAction label={manageLabel} onClick={onManage} />
      ) : null}
      <CodingPlanMetaSeparator
        visible={Boolean(
          (subscriptionTimeLabel || extraAction || manageLabel || fallbackStatusLabel) &&
          unlinkLabel,
        )}
      />
      {unlinkLabel && onUnlink ? (
        <CodingPlanMetaAction label={unlinkLabel} loading={unlinkLoading} onClick={onUnlink} />
      ) : null}
    </span>
  );
}

export function StartPlanStatusMeta({
  expireTime,
  entitlements,
  hasQuota = false,
  refreshing = false,
  onRefresh,
}: {
  expireTime?: string | null;
  entitlements?: UsageEntitlementSubscriptionDetail["entitlements"];
  hasQuota?: boolean;
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  const { intl, locale } = useSparkIntl();
  const [currentTime, setCurrentTime] = useState(() => Date.now());
  useEffect(() => {
    setCurrentTime(Date.now());
  }, [entitlements]);
  useEffect(() => {
    const pendingTime = resolvePendingStartPlanEffectiveTime(entitlements, currentTime);
    if (!pendingTime) return;
    const effectiveAt = Date.parse(pendingTime);
    const remainingMs = effectiveAt - Date.now();
    if (!Number.isFinite(effectiveAt) || remainingMs < 0) return;
    // setTimeout has an upper limit of about 24.8 days; a long schedule wakes in segments, and the refresh button is switched when the time arrives.
    const timeout = window.setTimeout(
      () => setCurrentTime(Date.now()),
      Math.min(remainingMs + 1, 2_147_483_647),
    );
    return () => window.clearTimeout(timeout);
  }, [currentTime, entitlements]);
  const statusState = resolveStartPlanStatusMetaState({
    entitlements,
    hasQuota,
    now: currentTime,
  });
  const pendingEffectiveTime =
    statusState === "pending"
      ? resolvePendingStartPlanEffectiveTime(entitlements, currentTime)
      : null;
  const pendingEffectiveTimeLabel = pendingEffectiveTime
    ? intl.formatMessage(
        { id: "settings.modelProvider.startPlan.pendingUntil" },
        { date: formatStartPlanEffectiveDate(pendingEffectiveTime, locale) },
      )
    : null;
  const normalizedExpireTime = expireTime?.trim();
  const expireTimeLabel = normalizedExpireTime
    ? intl.formatMessage(
        { id: "settings.modelProvider.startPlan.expiresAt" },
        {
          date: formatStartPlanExpireDate(normalizedExpireTime, locale),
        },
      )
    : null;
  // Product semantics: when pending, show the schedule; when the time arrives but the quota bucket is not yet synced, provide an in-place refresh;
  // once the corresponding quota bucket appears, keep only the expiry date. The free plan has no management page, and the upgrade entry is on the right side of the card.
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-ui-base text-foreground-subtle">
      {pendingEffectiveTimeLabel ? (
        <span className="whitespace-nowrap text-success">{pendingEffectiveTimeLabel}</span>
      ) : null}
      <CodingPlanMetaSeparator visible={Boolean(pendingEffectiveTimeLabel && expireTimeLabel)} />
      {statusState === "refreshable" && onRefresh ? (
        <>
          {/* Bug reason: the server creates the quota bucket only when a scheduled entitlement is due, and the local side may still show the old model.
              In-place refresh appears only when the quota bucket has not yet been obtained; plans that take effect immediately and have already synced successfully do not show it. */}
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="rounded-full border-success/30 bg-success/14 px-2.5 font-medium text-success hover:border-success/50 hover:bg-success/20 hover:text-success dark:border-success/40 dark:bg-success/18 dark:hover:bg-success/24"
            disabled={refreshing}
            onClick={onRefresh}
          >
            {refreshing ? (
              <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCwIcon className="size-3" aria-hidden="true" />
            )}
            {intl.formatMessage({
              id: "settings.modelProvider.startPlan.refreshEntitlement",
            })}
          </Button>
          <CodingPlanMetaSeparator visible={Boolean(expireTimeLabel)} />
        </>
      ) : null}
      {expireTimeLabel ? (
        <>
          {/* Bugfix: Start Plan does not show the renew time, and the status card keeps only the expiry date, to avoid misreading the free quota refresh time as a plan renewal. */}
          <span className="whitespace-nowrap">{expireTimeLabel}</span>
        </>
      ) : null}
    </span>
  );
}

export function resolveStartPlanStatusMetaState({
  entitlements,
  hasQuota,
  now = Date.now(),
}: {
  entitlements: UsageEntitlementSubscriptionDetail["entitlements"];
  hasQuota: boolean;
  now?: number;
}): "pending" | "refreshable" | "settled" {
  const effectiveTimes = (entitlements ?? []).flatMap((entitlement) => {
    const effectiveTime = entitlement.effectiveTime?.trim();
    if (!effectiveTime) return [];
    const milliseconds = Date.parse(effectiveTime);
    return Number.isFinite(milliseconds) ? [milliseconds] : [];
  });
  if (effectiveTimes.some((milliseconds) => milliseconds > now)) {
    return "pending";
  }
  if (
    !hasQuota &&
    // effective_at=0 projects to the Unix Epoch, is the sentinel for immediate effect, and does not belong to scheduled entitlements.
    effectiveTimes.some((milliseconds) => milliseconds > 0 && milliseconds <= now)
  ) {
    return "refreshable";
  }
  return "settled";
}

export function resolvePendingStartPlanEffectiveTime(
  entitlements: UsageEntitlementSubscriptionDetail["entitlements"],
  now = Date.now(),
): string | null {
  const futureTimes = (entitlements ?? []).flatMap((entitlement) => {
    const effectiveTime = entitlement.effectiveTime?.trim();
    if (!effectiveTime) return [];
    const milliseconds = Date.parse(effectiveTime);
    return Number.isFinite(milliseconds) && milliseconds > now
      ? [{ effectiveTime, milliseconds }]
      : [];
  });
  futureTimes.sort((left, right) => left.milliseconds - right.milliseconds);
  return futureTimes[0]?.effectiveTime ?? null;
}

export function formatStartPlanEffectiveDate(
  value: string,
  locale: string,
  now = Date.now(),
): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const currentDate = new Date(now);
  const dayDifference =
    resolveLocalCalendarDayIndex(date) - resolveLocalCalendarDayIndex(currentDate);
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
  if (dayDifference === 0 || dayDifference === 1) {
    const relativeDay = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
      dayDifference,
      "day",
    );
    const displayDay = relativeDay.replace(/^./u, (character) =>
      character.toLocaleUpperCase(locale),
    );
    return `${displayDay} ${time}`;
  }
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function resolveLocalCalendarDayIndex(date: Date): number {
  return Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);
}

function CodingPlanMetaSeparator({ visible }: { visible: boolean }) {
  return visible ? <span aria-hidden="true">·</span> : null;
}

function CodingPlanMetaAction({
  label,
  loading,
  onClick,
}: {
  label: string;
  loading?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="text-ui-base font-medium text-brand underline-offset-2 hover:text-brand/80 hover:underline disabled:pointer-events-none disabled:opacity-50"
      disabled={loading}
      onClick={onClick}
    >
      {label}
    </button>
  );
}

function resolveCodingPlanSubscriptionTime({
  renewTime,
  expireTime,
}: {
  renewTime?: string | null;
  expireTime?: string | null;
}): { kind: "renew" | "expire"; value: string } | null {
  const normalizedRenewTime = renewTime?.trim();
  if (normalizedRenewTime) {
    return { kind: "renew", value: normalizedRenewTime };
  }

  const normalizedExpireTime = expireTime?.trim();
  if (normalizedExpireTime) {
    return { kind: "expire", value: normalizedExpireTime };
  }

  return null;
}

function formatCodingPlanSubscriptionDate(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  const isCurrentYear = date.getUTCFullYear() === new Date().getUTCFullYear();
  return new Intl.DateTimeFormat(locale, {
    ...(isCurrentYear ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    // The subscription API returns date semantics, and formatting ISO midnight in the local timezone would make US timezones show the previous day.
    // When hiding the year within the same year, the judgment must also be made in UTC, otherwise a boundary timezone would misjudge "this year" as last year/next year.
    timeZone: "UTC",
  }).format(date);
}

export function formatStartPlanExpireDate(value: string, locale: string, now = Date.now()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  const isCurrentYear = date.getFullYear() === new Date(now).getFullYear();
  // Start Plan used to show only the expiry date, and within the same day it was impossible to tell exactly when the quota expires.
  // The expiry time is completed with hours and minutes in the client's local timezone, and still shows the year only across years.
  return new Intl.DateTimeFormat(locale, {
    ...(isCurrentYear ? {} : { year: "numeric" }),
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}
