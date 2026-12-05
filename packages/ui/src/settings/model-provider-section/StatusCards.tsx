import { CodingPlanEntryButton } from "@/settings/CodingPlanEntryButton.js";
/* eslint-disable max-lines -- The Coding Plan/Start Plan status card centrally orchestrates state, actions and plan blocks, and stays in one file for now to avoid scattering the state semantics. */
import {
  BIGMODEL_PROVIDER_ID,
  isStartPlanModelProviderId,
  resolveModelProviderFamilySpecByProviderId,
  type UsageEntitlementSubscriptionDetail,
  type UsageQuotaLimit,
  type SparkAccountAccess,
  type SparkProviderAccountAccess,
} from "@spark/shared";
import { InfoIcon, LoaderCircle } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button.js";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { logger } from "@/logger.js";
import { LocalizedCodingPlanQuotaResetAction } from "@/components/coding-plan-quota-reset/CodingPlanQuotaResetAction.js";
import { CodingPlanQuotaResetOpportunity } from "@/components/coding-plan-quota-reset/CodingPlanQuotaResetOpportunity.js";
import { buildCodingPlanQuotaResetDialogConfig } from "@/components/coding-plan-quota-reset/buildCodingPlanQuotaResetDialogConfig.js";
import {
  CodingPlanBillingDiscountBadge,
  useCodingPlanBillingDiscount,
} from "@/CodingPlanBillingDiscount.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useCodingPlanQuotaResetUi } from "@/hooks/useCodingPlanQuotaResetUi.js";
import { formatQuotaResetTime, isSameLimitCategory } from "@/lib/codingPlanQuotaPresentation.js";
import {
  mergeCodingPlanQuotaResetOpportunityBadges,
  resolveCodingPlanQuotaResetActionCompletedAt,
  resolveCodingPlanQuotaResetLimit,
} from "@/lib/codingPlanQuotaResetUi.js";
import {
  createCodingPlanFunnelContext,
  resolveCodingPlanEntryPlanState,
  type CodingPlanFunnelContext,
} from "@/lib/codingPlanFunnelTelemetry.js";
import {
  type CodingPlanStatus,
  type CodingPlanProviderId,
  type TeamPlanAvailabilityReason,
} from "./constants.js";
import type { CodingPlanStatusPanelViewState } from "./codingPlanStatusPanelViewState.js";
import { CodingPlanStatusMeta, StartPlanStatusMeta } from "./CodingPlanStatusMeta.js";
import { CodingPlanStatusActions, CodingPlanUpgradeAction } from "./CodingPlanStatusActions.js";
import type { CodingPlanLoginOptions } from "./codingPlanPricingCards.js";
import type { PurchaseAudience } from "./codingPlanEnterpriseTiers.js";
import { StartPlanCard } from "./StartPlanCard.js";
import { StartPlanQuotaStatusCard } from "./StartPlanQuotaStatusCard.js";
import { resolveStartPlanQuotaCardEntries } from "./StartPlanBalanceCard.js";
import { useStartPlanPreview } from "./useStartPlanPreview.js";
import {
  BigModelRegistrationHint,
  isBigModelUnregisteredAuthError,
} from "./BigModelRegistrationHint.js";
import { formatQuotaModelDisplayName } from "./quotaModelDisplayName.js";

const CODING_PLAN_USAGE_SUMMARY_COLORS = [
  "var(--color-usage-chart-1)",
  "var(--color-usage-chart-2)",
  "var(--color-usage-chart-3)",
  "var(--color-usage-chart-4)",
] as const;

function PlanStatusCardSurface({
  planTitle,
  titleAccessory,
  statusMeta,
  trailingAction,
  usageContent,
}: {
  planTitle: string;
  titleAccessory?: ReactNode;
  statusMeta: ReactNode;
  trailingAction?: ReactNode;
  usageContent?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border bg-surface p-4">
      <div className="flex min-w-0 items-center justify-between gap-3 max-sm:flex-col max-sm:items-stretch">
        <div className="min-w-0 space-y-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <h3 className="min-w-0 truncate text-ui-lg font-semibold leading-5 text-foreground">
              {planTitle}
            </h3>
            {titleAccessory}
          </div>
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {statusMeta}
          </div>
        </div>
        {trailingAction ? (
          <div className="shrink-0 max-sm:flex max-sm:w-full max-sm:[&>button]:w-full">
            {trailingAction}
          </div>
        ) : null}
      </div>
      {usageContent ? (
        <>
          <div className="my-4 border-t border-border" />
          {usageContent}
        </>
      ) : null}
    </div>
  );
}

export function ModelProviderLoadingCard({ loadingLabel }: { loadingLabel: string }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-3">
      <div className="flex items-center gap-2 text-ui-base text-foreground-subtle">
        <LoaderCircle className="size-4 animate-spin" />
        <span>{loadingLabel}</span>
      </div>
    </div>
  );
}

export function PresetProviderPlaceholderCard({
  displayName,
  messageId = "settings.modelProvider.presetEmpty",
}: {
  displayName: string;
  messageId?: string;
}) {
  const { intl } = useSparkIntl();

  return (
    <div className="bg-background/50 rounded-2xl p-3">
      <div className="text-ui-lg font-semibold text-foreground">{displayName}</div>
      <div className="mt-1 text-ui-base text-foreground-subtle">
        {intl.formatMessage({ id: messageId })}
      </div>
    </div>
  );
}

export function CodingPlanStatusPanel({
  providerId,
  providerName,
  status,
  viewState,
  loginLoading,
  disconnectLoading,
  purchaseUrl,
  planLevel,
  inactivePlanTitle,
  subscriptionRenewTime,
  subscriptionExpireTime,
  subscriptionDetails,
  quotaLimits = [],
  mcpQuotaLimit = null,
  authError,
  onOpenRegistration,
  onLogin,
  onRetry,
  reloginOnFailure = false,
  onOpenPurchase,
  onDisconnect,
  onOpenUpgradePlans,
  purchaseInitialAudience = "personal",
  loginActionPlacement = "inline",
  loginActionVisible = false,
  usageDetailsVisible = true,
  upgradeActionVisible = true,
  upgradePlansVisible: controlledUpgradePlansVisible,
  onUpgradePlansVisibleChange,
  startPlanPreviewVisible = true,
  statusLabelId,
  statusMessage,
  teamPlanAvailabilityReason,
  quotaResetSourceKey,
  quotaResetAccountAccess,
  onQuotaResetEntitlementRefresh,
}: {
  providerId: CodingPlanProviderId;
  providerName: string;
  status: CodingPlanStatus;
  viewState?: CodingPlanStatusPanelViewState;
  loginLoading?: boolean;
  disconnectLoading?: boolean;
  purchaseUrl?: string;
  planLevel?: string | null;
  inactivePlanTitle?: string | null;
  subscriptionRenewTime?: string | null;
  subscriptionExpireTime?: string | null;
  subscriptionDetails?: UsageEntitlementSubscriptionDetail[];
  quotaLimits?: UsageQuotaLimit[];
  /** Official Server MCP quota (the total quota issued by the server). It is not in quota.limits[] and is passed through separately by the nav item. */
  mcpQuotaLimit?: UsageQuotaLimit | null;
  authError?: string | null;
  onOpenRegistration?: () => void;
  onLogin?: (options?: CodingPlanLoginOptions) => number | void | Promise<void>;
  /** A credential fetch failure offers an active re-login, and does not automatically log out the account on that basis. */
  reloginOnFailure?: boolean;
  /** A Start plan fetch failure follows the Host manual refresh, and does not force a re-login. */
  onRetry?: () => void;
  onOpenPurchase?: (url: string) => void;
  onDisconnect?: () => void;
  onOpenUpgradePlans?: (options: {
    initialAudience: PurchaseAudience;
    funnelContext: CodingPlanFunnelContext | null;
  }) => void;
  /** After the native panel was removed, the Team status card still must pass the purchase target to the unified upgrade entry. */
  purchaseInitialAudience?: PurchaseAudience;
  loginActionPlacement?: "inline" | "trailing";
  loginActionVisible?: boolean;
  usageDetailsVisible?: boolean;
  upgradeActionVisible?: boolean;
  upgradePlansVisible?: boolean;
  onUpgradePlansVisibleChange?: (visible: boolean) => void;
  startPlanPreviewVisible?: boolean;
  statusLabelId?: string;
  statusMessage?: string | null;
  teamPlanAvailabilityReason?: TeamPlanAvailabilityReason;
  /** Team Plan must pass the full connection key, to avoid sharing reset state with the personal plan of the same provider. */
  quotaResetSourceKey?: string;
  quotaResetAccountAccess?: SparkProviderAccountAccess | SparkAccountAccess;
  onQuotaResetEntitlementRefresh?: () => void | Promise<void>;
}) {
  const { intl } = useSparkIntl();
  const billingDiscount = useCodingPlanBillingDiscount();
  const [internalUpgradePlansVisible, setInternalUpgradePlansVisible] = useState(false);
  const [startPlanEntitlementRefreshing, setStartPlanEntitlementRefreshing] = useState(false);
  const upgradePlansVisible = controlledUpgradePlansVisible ?? internalUpgradePlansVisible;
  const setUpgradePlansVisible = onUpgradePlansVisibleChange ?? setInternalUpgradePlansVisible;
  const refreshStartPlanEntitlement = async () => {
    if (!onQuotaResetEntitlementRefresh || startPlanEntitlementRefreshing) {
      return;
    }
    setStartPlanEntitlementRefreshing(true);
    try {
      await onQuotaResetEntitlementRefresh();
    } catch (error) {
      // A quota bucket may still be briefly not ready after the effective time. When a refresh fails the button must be kept for retry,
      // and a single network error must not converge "not yet synced" wrongly into completed.
      logger.warn("[ModelProviderSection] Failed to refresh the Start Plan entitlement", {
        error: error instanceof Error ? error.message : String(error),
        providerId,
      });
    } finally {
      setStartPlanEntitlementRefreshing(false);
    }
  };
  const effectiveViewState = viewState ?? {
    displayStatus: status,
    actionStatus: status,
    balanceStatus: status,
    loginLoading: loginLoading === true,
  };
  const isDisconnected = effectiveViewState.displayStatus === "disconnected";
  const isChecking = effectiveViewState.displayStatus === "checking";
  const isUnavailable = effectiveViewState.displayStatus === "unavailable";
  const isUnsupported = effectiveViewState.displayStatus === "unsupported";
  const isPurchased = effectiveViewState.displayStatus === "purchased";
  const isNotPurchased = effectiveViewState.displayStatus === "notPurchased";
  const actionIsDisconnected = effectiveViewState.actionStatus === "disconnected";
  const isStartPlanProvider = isStartPlanModelProviderId(providerId);
  const providerIcon =
    resolveModelProviderFamilySpecByProviderId(providerId)?.oauthProviderId ?? null;
  const canDisconnectProvider =
    !isStartPlanProvider &&
    Boolean(onDisconnect) &&
    !isDisconnected &&
    !isChecking &&
    !isUnavailable &&
    !isUnsupported;
  const loginButtonId = isStartPlanProvider
    ? isUnavailable
      ? "chat.error.action.relogin"
      : "settings.modelProvider.startPlan.login"
    : "settings.modelProvider.codingPlan.connect";
  const defaultStatusBadgeId = isUnsupported
    ? "settings.modelProvider.codingPlan.status.unsupported"
    : isDisconnected
      ? "settings.modelProvider.codingPlan.status.disconnected"
      : isChecking
        ? "settings.modelProvider.codingPlan.status.checking"
        : isUnavailable
          ? "settings.modelProvider.codingPlan.status.unavailable"
          : isPurchased
            ? "settings.modelProvider.codingPlan.status.purchased"
            : "settings.modelProvider.codingPlan.status.notPurchased";
  // The checking state may still carry the previous round's team error; the status row presents only the current checking state, to avoid double icons and the old error flashing.
  const statusBadgeId = isChecking
    ? defaultStatusBadgeId
    : (statusLabelId ??
      (isStartPlanProvider && isDisconnected
        ? "settings.modelProvider.startPlan.status.loginRequired"
        : isStartPlanProvider && isNotPurchased
          ? "settings.modelProvider.startPlan.status.noPlan"
          : defaultStatusBadgeId));
  const statusBadgeMessage = isChecking ? undefined : statusMessage?.trim();
  // Display text is not the state authority. Team Plan interaction reads only the explicit business reason,
  // to avoid a Project Key error being misjudged as "team plan not assigned" by a translation key.
  const teamPlanUnavailableStatusVisible =
    teamPlanAvailabilityReason === "not-allocated" || teamPlanAvailabilityReason === "expired";
  const teamPlanWarningVisible = !isChecking && teamPlanAvailabilityReason !== undefined;
  const recoverableUnavailable =
    effectiveViewState.actionStatus === "unavailable" && !teamPlanUnavailableStatusVisible;
  const reloginVisible = recoverableUnavailable && reloginOnFailure && Boolean(onLogin);
  const retryVisible =
    (recoverableUnavailable ||
      statusLabelId === "settings.modelProvider.codingPlan.status.unavailable") &&
    !reloginVisible &&
    Boolean(onRetry);
  const trailingLoginVisible =
    !reloginVisible &&
    !retryVisible &&
    loginActionVisible &&
    loginActionPlacement === "trailing" &&
    (actionIsDisconnected || recoverableUnavailable) &&
    Boolean(onLogin);
  const rawPlanLevel = planLevel?.trim() ?? "";
  const normalizedPlanLevel = rawPlanLevel.toUpperCase();
  const isMaxPlanLevel = isMaxCodingPlanLevel(rawPlanLevel);
  const displayPlanLevel = /^GLM[\s_-]+CODING\b/i.test(rawPlanLevel)
    ? formatQuotaModelDisplayName(rawPlanLevel)
    : normalizedPlanLevel;
  const canUpgrade =
    // Max is already the highest level but still needs a renewal entry, and the button must not be hidden just because it cannot be upgraded.
    upgradeActionVisible && isPurchased && !isChecking && !isUnsupported;
  const canManageCodingPlan =
    !isDisconnected &&
    !isChecking &&
    !isUnsupported &&
    isPurchased &&
    Boolean(purchaseUrl) &&
    Boolean(onOpenPurchase);
  const disconnectedStartPlanPricingVisible =
    isStartPlanProvider && (isDisconnected || isNotPurchased);
  const startPlanCardVisible =
    startPlanPreviewVisible && disconnectedStartPlanPricingVisible && !upgradePlansVisible;
  const startPlanPreview = useStartPlanPreview({
    enabled: startPlanCardVisible,
  });
  const shouldShowBigModelRegistrationHint =
    isChecking &&
    providerIcon === BIGMODEL_PROVIDER_ID &&
    isBigModelUnregisteredAuthError(authError);
  const createSettingPlanCardFunnelContext = (eventText: string) =>
    createCodingPlanFunnelContext({
      providerId,
      // Fix reason: the upgrade entry of Start Plan and the ordinary Coding Plan plan card belong to different link modes,
      // and the tracking must be identified separately, to avoid misclassifying Start Plan users as coming from the ordinary plan card.
      upgradeSource: isStartPlanProvider ? "setting_start_plan_card" : "setting_plan_card",
      eventRegion: "app.setting",
      eventText,
      entryPlanState: resolveCodingPlanEntryPlanState({
        displayStatus: effectiveViewState.displayStatus,
        providerId,
        planLevel,
      }),
    });
  const openUpgradePlans = (
    initialAudience: PurchaseAudience,
    nextFunnelContext: CodingPlanFunnelContext | null,
  ) => {
    if (onOpenUpgradePlans) {
      // The Coding Plan purchase flow should no longer stay mounted inside Model Settings;
      // the status card is only responsible for initiating the intent, and the dialog hook hosts the purchase panel.
      onOpenUpgradePlans({
        initialAudience,
        funnelContext: nextFunnelContext,
      });
      return;
    }
    setUpgradePlansVisible(true);
  };
  const upgradeAction = canUpgrade ? (
    <CodingPlanUpgradeAction
      loginLoading={effectiveViewState.loginLoading}
      upgradePlansVisible={upgradePlansVisible}
      actionLabelId={
        isMaxPlanLevel
          ? "settings.modelProvider.codingPlan.renew"
          : "settings.modelProvider.codingPlan.upgrade"
      }
      billingDiscountActive={isStartPlanProvider && billingDiscount.active}
      billingDiscountConfig={billingDiscount.config}
      onUpgradePlansVisibleChange={(visible) => {
        if (visible) {
          openUpgradePlans(
            purchaseInitialAudience,
            createSettingPlanCardFunnelContext(
              intl.formatMessage({
                id: isMaxPlanLevel
                  ? "settings.modelProvider.codingPlan.renew"
                  : "settings.modelProvider.codingPlan.upgrade",
              }),
            ),
          );
          return;
        }
        setUpgradePlansVisible(visible);
      }}
    />
  ) : null;
  const buyAction =
    !isStartPlanProvider && !canUpgrade && isNotPurchased && !isChecking && !isUnsupported ? (
      <CodingPlanEntryButton
        type="button"
        size="lg"
        // The not-purchased state may also be waiting for the entitlement API to return; it must then be disabled like the Upgrade
        // button, to avoid an old notPurchased snapshot being submitted early as the purchase entry.
        disabled={effectiveViewState.loginLoading}
        onClick={() => {
          openUpgradePlans(
            purchaseInitialAudience,
            createSettingPlanCardFunnelContext(
              intl.formatMessage({
                id: "settings.modelProvider.codingPlan.subscribe",
              }),
            ),
          );
        }}
      >
        {/* Single-card sync may lag behind the global plan query; disabling alone would lose the waiting feedback, so it stays consistent with Upgrade. */}
        {effectiveViewState.loginLoading ? (
          <LoaderCircle className="size-3.5 animate-spin" />
        ) : null}
        {intl.formatMessage({
          id: "settings.modelProvider.codingPlan.subscribe",
        })}
      </CodingPlanEntryButton>
    ) : null;
  const inlineDisconnectVisible = canDisconnectProvider && !isPurchased;
  const planTitle = resolveCodingPlanStatusCardTitle({
    isPurchased,
    isUnavailable,
    isStartPlanProvider,
    inactivePlanTitle,
    rawPlanLevel,
    displayPlanLevel,
    startPlanTitle: intl.formatMessage({
      id: "settings.modelProvider.planCard.startPlan",
    }),
    codingPlanTitle: intl.formatMessage({
      id: "settings.modelProvider.planCard.codingPlan",
    }),
  });
  const titleBillingDiscountVisible = !isStartPlanProvider && billingDiscount.active;
  const notPurchasedStatusLabel = isNotPurchased ? (
    <span className="flex w-fit items-center gap-1.5 text-foreground-subtle">
      <InfoIcon className="size-3 shrink-0" aria-hidden="true" />
      <span>{intl.formatMessage({ id: statusBadgeId })}</span>
    </span>
  ) : null;
  const startPlanEntries = resolveStartPlanQuotaCardEntries({
    plans: subscriptionDetails ?? [],
    limits: quotaLimits,
  });
  const statusMeta =
    isPurchased && isStartPlanProvider ? (
      // Product semantics: the trial plan usage card does not show the "Manage" and "Unlink" actions (the free plan has no management page,
      // and the login state is managed by the family-level connection mode), and keeps only the expiry time and the upgrade Coding Plan entry on the right.
      <StartPlanStatusMeta
        expireTime={subscriptionExpireTime}
        entitlements={subscriptionDetails?.[0]?.entitlements}
        hasQuota={hasStartPlanEntitlementQuota(
          subscriptionDetails?.[0]?.entitlements,
          startPlanEntries[0]?.limits ?? quotaLimits,
        )}
        refreshing={startPlanEntitlementRefreshing}
        onRefresh={refreshStartPlanEntitlement}
      />
    ) : isPurchased ? (
      <CodingPlanStatusMeta
        renewTime={subscriptionRenewTime}
        expireTime={subscriptionExpireTime}
        manageLabel={
          canManageCodingPlan
            ? intl.formatMessage({
                id: "settings.modelProvider.codingPlan.manage",
              })
            : null
        }
        unlinkLabel={
          canDisconnectProvider
            ? intl.formatMessage({
                id: "settings.modelProvider.codingPlan.disconnect",
              })
            : null
        }
        unlinkLoading={disconnectLoading}
        onManage={
          canManageCodingPlan && purchaseUrl && onOpenPurchase
            ? () => onOpenPurchase(purchaseUrl)
            : undefined
        }
        onUnlink={canDisconnectProvider ? onDisconnect : undefined}
      />
    ) : shouldShowBigModelRegistrationHint ? (
      <BigModelRegistrationHint onOpenRegistration={onOpenRegistration} />
    ) : inlineDisconnectVisible ? (
      <CodingPlanStatusMeta
        statusLabel={notPurchasedStatusLabel ?? intl.formatMessage({ id: statusBadgeId })}
        unlinkLabel={intl.formatMessage({
          id: "settings.modelProvider.codingPlan.disconnect",
        })}
        unlinkLoading={disconnectLoading}
        onUnlink={onDisconnect}
      />
    ) : (
      <span
        className={
          teamPlanWarningVisible
            ? "flex w-fit items-center gap-1.5 text-ui-base text-warning"
            : "flex w-fit items-center gap-1.5 text-ui-base text-foreground-subtle"
        }
      >
        {isChecking ? <LoaderCircle className="size-3 animate-spin" /> : null}
        {isNotPurchased || teamPlanWarningVisible ? (
          <InfoIcon className="size-3 shrink-0" aria-hidden="true" />
        ) : null}
        {statusBadgeMessage || intl.formatMessage({ id: statusBadgeId })}
      </span>
    );
  const usageCardsVisible =
    usageDetailsVisible &&
    isPurchased &&
    (isStartPlanProvider || hasDisplayableCodingPlanUsageLimits(quotaLimits));
  // When already logged in for the same family, the default login action only refreshes; an active recovery after a credential failure must be forced into OAuth.
  const trailingAction = reloginVisible ? (
    <Button
      type="button"
      size="lg"
      onClick={() => onLogin?.({ forceOAuth: true })}
      disabled={effectiveViewState.loginLoading}
    >
      {intl.formatMessage({ id: "login.expired.action" })}
    </Button>
  ) : retryVisible ? (
    <Button type="button" size="lg" onClick={onRetry} disabled={effectiveViewState.loginLoading}>
      {intl.formatMessage({ id: "common.retry" })}
    </Button>
  ) : trailingLoginVisible ? (
    <Button
      type="button"
      size="lg"
      onClick={() => onLogin?.()}
      disabled={effectiveViewState.loginLoading}
    >
      {effectiveViewState.loginLoading ? <LoaderCircle className="size-3.5 animate-spin" /> : null}
      {intl.formatMessage({ id: loginButtonId }, { provider: providerName })}
    </Button>
  ) : upgradeAction ? (
    // Upgrade is the primary action of the Plan Card, and belongs to the card-level actions together with the connect entry.
    // Placed next to the title it would jitter as the title wraps; placed on the right with same-size buttons, both hierarchy and position are more stable.
    upgradeAction
  ) : buyAction ? (
    buyAction
  ) : null;
  const statusContent = (
    <>
      {isPurchased && statusLabelId === "settings.modelProvider.codingPlan.status.unavailable" ? (
        <span className="text-ui-base text-warning">
          {intl.formatMessage({ id: statusLabelId })}
        </span>
      ) : null}
      {statusMeta}
      <CodingPlanStatusActions
        providerName={providerName}
        isDisconnected={actionIsDisconnected}
        isUnavailable={recoverableUnavailable}
        isPurchased={isPurchased}
        loginLoading={effectiveViewState.loginLoading}
        loginButtonId={loginButtonId}
        loginVisible={
          loginActionVisible && !trailingLoginVisible && !reloginVisible && !retryVisible
        }
        canDisconnectProvider={inlineDisconnectVisible ? false : canDisconnectProvider}
        disconnectLoading={disconnectLoading}
        onLogin={onLogin}
        onDisconnect={onDisconnect}
      />
    </>
  );
  const planCards =
    isStartPlanProvider && isPurchased && startPlanEntries.length > 0
      ? startPlanEntries.map(({ plan, limits: planLimits }, index) => (
          <PlanStatusCardSurface
            key={`${plan.productId}:${index}`}
            planTitle={plan.productName.trim() || planTitle}
            statusMeta={
              index === 0 ? (
                statusContent
              ) : (
                <StartPlanStatusMeta
                  expireTime={plan.expireTime}
                  entitlements={plan.entitlements}
                  hasQuota={hasStartPlanEntitlementQuota(plan.entitlements, planLimits)}
                  refreshing={startPlanEntitlementRefreshing}
                  onRefresh={refreshStartPlanEntitlement}
                />
              )
            }
            trailingAction={index === 0 ? trailingAction : undefined}
            usageContent={
              usageDetailsVisible &&
              (effectiveViewState.balanceStatus === "checking" || planLimits.length > 0) ? (
                <StartPlanQuotaStatusCard
                  isChecking={effectiveViewState.balanceStatus === "checking"}
                  limits={planLimits}
                  embedded
                />
              ) : undefined
            }
          />
        ))
      : [
          <PlanStatusCardSurface
            key="current-plan"
            planTitle={planTitle}
            titleAccessory={
              titleBillingDiscountVisible ? (
                <CodingPlanBillingDiscountBadge config={billingDiscount.config} size="compact" />
              ) : undefined
            }
            statusMeta={statusContent}
            trailingAction={trailingAction}
            usageContent={
              usageCardsVisible ? (
                isStartPlanProvider ? (
                  // The server contract guarantees balances belong only to active plans: a purchased snapshot always carries plan details,
                  // so the multi-card path is necessarily usable. The fallback branch (the nav item has no plan details) must not stuff the full quotaLimits
                  // into a single card, otherwise unattributed buckets would violate the convention that "a bucket with no matching plan_id must not attach to any card";
                  // while the balance has not settled, keep only the query placeholder.
                  effectiveViewState.balanceStatus === "checking" ? (
                    <StartPlanQuotaStatusCard
                      isChecking
                      limits={[]}
                      expireTime={subscriptionExpireTime}
                      embedded
                    />
                  ) : undefined
                ) : (
                  <CodingPlanUsageSummaryCards
                    limits={quotaLimits}
                    mcpQuotaLimit={mcpQuotaLimit}
                    sourceKey={quotaResetSourceKey ?? providerId}
                    preferredProviderId={providerId}
                    accountAccess={quotaResetAccountAccess}
                    onEntitlementRefresh={onQuotaResetEntitlementRefresh}
                  />
                )
              ) : undefined
            }
          />,
        ];

  return (
    <div className="space-y-3">
      {planCards}

      {startPlanCardVisible && !startPlanPreview.loading && startPlanPreview.preview ? (
        <StartPlanCard preview={startPlanPreview.preview} />
      ) : null}
    </div>
  );
}

export function hasStartPlanEntitlementQuota(
  entitlements: UsageEntitlementSubscriptionDetail["entitlements"],
  limits: readonly UsageQuotaLimit[],
): boolean {
  const entitlementIds = new Set(
    (entitlements ?? [])
      .map((entitlement) => entitlement.entitlementId.trim().toLowerCase())
      .filter(Boolean),
  );
  if (entitlementIds.size === 0) {
    return limits.length > 0;
  }
  return limits.some((limit) => entitlementIds.has(limit.type.trim().toLowerCase()));
}

export function resolveCodingPlanStatusCardTitle({
  isPurchased,
  isUnavailable = false,
  isStartPlanProvider,
  inactivePlanTitle,
  rawPlanLevel,
  displayPlanLevel,
  startPlanTitle,
  codingPlanTitle,
}: {
  isPurchased: boolean;
  isUnavailable?: boolean;
  isStartPlanProvider: boolean;
  inactivePlanTitle?: string | null;
  rawPlanLevel: string;
  displayPlanLevel: string;
  startPlanTitle: string;
  codingPlanTitle: string;
}): string {
  if (!isPurchased) {
    return inactivePlanTitle?.trim() || (isStartPlanProvider ? startPlanTitle : codingPlanTitle);
  }

  if (isStartPlanProvider) {
    // The Start provider occasionally carries the entitlement snapshot of a paid Coding Plan of the same brand.
    // Only a real Start entitlement continues to show Start Plan; otherwise the backend entitlement name must be shown, to avoid a paying user seeing a free-plan title.
    return isStartPlanEntitlementName(rawPlanLevel)
      ? startPlanTitle
      : displayPlanLevel || startPlanTitle;
  }

  return displayPlanLevel || codingPlanTitle;
}

function isStartPlanEntitlementName(planLevel: string): boolean {
  const normalized = planLevel.trim().toLowerCase();
  return (
    normalized === "start" || normalized === "start plan" || normalized.endsWith(" start plan")
  );
}

function isMaxCodingPlanLevel(planLevel: string): boolean {
  return /(^|[\s_-])MAX($|[\s_-])/i.test(planLevel);
}

function CodingPlanUsageSummaryCards({
  limits,
  mcpQuotaLimit,
  sourceKey,
  preferredProviderId,
  accountAccess,
  onEntitlementRefresh,
}: {
  limits: UsageQuotaLimit[];
  mcpQuotaLimit: UsageQuotaLimit | null;
  sourceKey: string;
  preferredProviderId: string;
  accountAccess?: SparkProviderAccountAccess | SparkAccountAccess;
  onEntitlementRefresh?: () => void | Promise<void>;
}) {
  const { intl, locale } = useSparkIntl();
  const [quotaResetDialogOpen, setQuotaResetDialogOpen] = useState(false);
  const resetUi = useCodingPlanQuotaResetUi({
    sourceKey,
    preferredProviderId,
    accountAccess,
    onEntitlementRefresh,
  });
  const fiveHourLimit = resolveCodingPlanQuotaResetLimit(
    findUsageLimit(limits, "TOKENS_LIMIT", 3, 5),
    resetUi.entry,
  );
  const weeklyLimit = resolveCodingPlanQuotaResetLimit(
    findUsageLimit(limits, "TOKENS_LIMIT", 6),
    resetUi.week.entry,
  );
  const standardCards = [
    createCodingPlanUsageSummaryCard({
      key: "fiveHour",
      label: intl.formatMessage({
        id: "settings.usage.entitlementFiveHourUsage",
      }),
      limit: fiveHourLimit ?? undefined,
      progressColor: CODING_PLAN_USAGE_SUMMARY_COLORS[0],
      resetTimeFormat: "dateTime",
    }),
    createCodingPlanUsageSummaryCard({
      key: "weekly",
      label: intl.formatMessage({
        id: "settings.usage.entitlementWeeklyUsage",
      }),
      limit: weeklyLimit ?? undefined,
      progressColor: CODING_PLAN_USAGE_SUMMARY_COLORS[1],
      resetTimeFormat: "date",
    }),
    createCodingPlanUsageSummaryCard({
      key: "monthlyTool",
      label: intl.formatMessage({
        id: "settings.usage.entitlementMonthlyMcpUsage",
      }),
      limit: findUsageLimit(limits, "TIME_LIMIT", 5, 1),
      progressColor: CODING_PLAN_USAGE_SUMMARY_COLORS[2],
      resetTimeFormat: "date",
    }),
    createCodingPlanUsageSummaryCard({
      key: "serverMcp",
      label: intl.formatMessage({
        id: "settings.usage.entitlementServerMcpUsage",
      }),
      limit: mcpQuotaLimit ?? undefined,
      progressColor: "var(--color-usage-chart-5)",
      // The official Server MCP quota resets by calendar day, with the reset time always 00:00, using the date rule uniform with other quota cards.
      resetTimeFormat: "date",
    }),
  ].filter((card): card is CodingPlanUsageSummaryCard => card !== null);
  const cards =
    standardCards.length > 0
      ? standardCards
      : limits
          .filter(isDisplayableUsageLimit)
          .slice(0, 3)
          .map((limit, index) => ({
            key: `generic-${index}`,
            label: resolveGenericUsageLimitLabel(limit, intl),
            limit,
            progressColor:
              CODING_PLAN_USAGE_SUMMARY_COLORS[index % CODING_PLAN_USAGE_SUMMARY_COLORS.length] ??
              CODING_PLAN_USAGE_SUMMARY_COLORS[0],
            resetTimeFormat: "date" as const,
          }));

  const fiveHourCardVisible = cards.some((card) => card.key === "fiveHour");
  const weeklyCardVisible = cards.some((card) => card.key === "weekly");
  // The five-hour and weekly opportunities are merged into one badge, with the counts added up and the countdown taking the earliest expiring tier.
  // Bugfix: the badge and button were once hidden on the rule "if 100% remains, a reset has no benefit". Redeeming rewrites the remainder to 100%,
  // and the remaining opportunities of the same type are then hidden, so the user thinks the card is lost. Show it whenever the quota card exists and an opportunity is available.
  const opportunityBadge = mergeCodingPlanQuotaResetOpportunityBadges([
    {
      count: resetUi.entry?.opportunityCount ?? 0,
      expiresAt: resetUi.entry?.opportunityExpiresAt ?? null,
      visible: fiveHourCardVisible && resetUi.opportunityVisible,
    },
    {
      count: resetUi.week.entry?.opportunityCount ?? 0,
      expiresAt: resetUi.week.entry?.opportunityExpiresAt ?? null,
      visible: weeklyCardVisible && resetUi.week.opportunityVisible,
    },
  ]);
  const quotaResetDialog = buildCodingPlanQuotaResetDialogConfig({
    fiveHourEnabled: Boolean(fiveHourLimit),
    resetUi,
    usageItems: cards.map((card) => {
      const percentage = resolveLimitRemainingPercentage(card.limit);
      return {
        color: card.progressColor,
        id: card.key,
        label: card.label,
        percentage,
        resetTime: formatQuotaResetTime({
          locale,
          value: card.limit.nextResetTime,
          format: card.resetTimeFormat,
          compactToday: card.resetTimeFormat === "dateTime",
        }),
        value: formatRemainingPercentage(locale, percentage),
      };
    }),
    weekEnabled: Boolean(weeklyLimit),
  });

  return (
    <div className="space-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <h4 className="text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: "settings.usage.quotaTitle" })}
        </h4>
        {(fiveHourCardVisible && resetUi.entry) || (weeklyCardVisible && resetUi.week.entry) ? (
          <CodingPlanQuotaResetOpportunity
            count={opportunityBadge.count}
            dialog={quotaResetDialog}
            dialogOpen={quotaResetDialogOpen}
            expiresAt={opportunityBadge.expiresAt}
            placement="inline"
            visible={opportunityBadge.visible}
            onDialogOpenChange={setQuotaResetDialogOpen}
          />
        ) : null}
      </div>
      <div className="flex w-full gap-2 max-sm:flex-col">
        {cards.map((card) => (
          <PlanUsageMetricCard
            key={card.key}
            action={
              // The entry next to the quota title only opens the unified dialog; the actual redemption is triggered by the button of the corresponding type inside the dialog.
              // Bugfix: here opportunityBadge.count <= 1 was once additionally required, which instead hid
              // the reset entry on the card when there were multiple opportunities (the Usage page was fixed, this place was missed). Align with the Usage page rule:
              // show it whenever an opportunity is available, and do not hide it for a full quota or multiple cards.
              card.key === "fiveHour" &&
              resetUi.entry &&
              (resetUi.opportunityVisible ||
                resetUi.processing ||
                resetUi.entry.status === "completed") ? (
                <LocalizedCodingPlanQuotaResetAction
                  completedAt={resolveCodingPlanQuotaResetActionCompletedAt(resetUi)}
                  processing={resetUi.processing}
                  onOpenDialog={() => setQuotaResetDialogOpen(true)}
                />
              ) : card.key === "weekly" &&
                resetUi.week.entry &&
                (resetUi.week.opportunityVisible ||
                  resetUi.week.processing ||
                  resetUi.week.entry.status === "completed") ? (
                <LocalizedCodingPlanQuotaResetAction
                  completedAt={resolveCodingPlanQuotaResetActionCompletedAt(resetUi.week)}
                  processing={resetUi.week.processing}
                  resetType="WEEK"
                  onOpenDialog={() => setQuotaResetDialogOpen(true)}
                />
              ) : undefined
            }
            label={card.label}
            limit={card.limit}
            infoDescription={
              card.key === "serverMcp"
                ? intl.formatMessage({
                    id: "sidebar.usage.plan.sparkMcpDescription",
                  })
                : undefined
            }
            progressColor={card.progressColor}
            resetTimeFormat={card.resetTimeFormat}
          />
        ))}
      </div>
    </div>
  );
}

interface CodingPlanUsageSummaryCard {
  key: string;
  label: string;
  limit: UsageQuotaLimit;
  progressColor: string;
  resetTimeFormat: "date" | "dateTime";
}

function createCodingPlanUsageSummaryCard(card: {
  key: string;
  label: string;
  limit: UsageQuotaLimit | undefined;
  progressColor: string;
  resetTimeFormat: "date" | "dateTime";
}): CodingPlanUsageSummaryCard | null {
  // The Coding Plan remaining quota display must, like the sidebar/context, show only the quota items the API actually returns.
  // limits[0]/[1]/[2] must no longer be used as a fallback, otherwise the provider detail would always show three cards, inconsistent with other entries.
  if (!card.limit) {
    return null;
  }
  return {
    key: card.key,
    label: card.label,
    limit: card.limit,
    progressColor: card.progressColor,
    resetTimeFormat: card.resetTimeFormat,
  };
}

function hasDisplayableCodingPlanUsageLimits(limits: UsageQuotaLimit[]): boolean {
  return Boolean(
    findUsageLimit(limits, "TOKENS_LIMIT", 3, 5) ||
    findUsageLimit(limits, "TOKENS_LIMIT", 6) ||
    findUsageLimit(limits, "TIME_LIMIT", 5, 1) ||
    limits.some(isDisplayableUsageLimit),
  );
}

function isDisplayableUsageLimit(limit: UsageQuotaLimit): boolean {
  return (
    typeof limit.percentage === "number" ||
    typeof limit.remaining === "number" ||
    typeof limit.currentValue === "number" ||
    typeof limit.usage === "number"
  );
}

function resolveGenericUsageLimitLabel(
  limit: UsageQuotaLimit,
  intl: ReturnType<typeof useSparkIntl>["intl"],
): string {
  if (limit.type === "TIME_LIMIT") {
    return intl.formatMessage({
      id: "settings.usage.entitlementMonthlyMcpUsage",
    });
  }
  // The quota limit of a Team Plan in the test environment may not be the personal Coding Plan's
  // TOKENS_LIMIT(3/5, 6) shape. The remaining quota should still be shown then, and must not go blank because the type is not in the whitelist.
  return intl.formatMessage({
    id: "settings.modelProvider.planCard.usage.totalTokens",
  });
}

function PlanUsageMetricCard({
  action,
  infoDescription,
  label,
  limit,
  progressColor,
  resetTimeFormat,
}: {
  action?: ReactNode;
  infoDescription?: string;
  label?: string;
  limit?: UsageQuotaLimit;
  progressColor: string;
  resetTimeFormat: "date" | "dateTime";
}) {
  const { locale } = useSparkIntl();
  const remainingPercentage = resolveLimitRemainingPercentage(limit);
  const progressPercentage = remainingPercentage ?? 0;
  const modelLabel = limit && limit.type !== "TIME_LIMIT" ? formatLimitModels(limit) : "";
  const resetTime = formatQuotaResetTime({
    locale,
    value: limit?.nextResetTime,
    format: resetTimeFormat,
    compactToday: resetTimeFormat === "dateTime",
  });

  return (
    <div className="min-w-0 flex-1 rounded-lg bg-surface p-3">
      {label ? (
        // A fixed 24px would make the 30px row box of a 20px UI font size overflow; a minimum height keeps the default alignment and also allows a large font to stretch it.
        <div className="flex min-h-6 min-w-0 items-center gap-1">
          <span className="min-w-0 truncate text-ui-base font-medium text-foreground">{label}</span>
          {infoDescription ? (
            <ControlHintTooltip title={infoDescription} standalone>
              <button
                type="button"
                aria-label={infoDescription}
                className="inline-flex size-4 shrink-0 items-center justify-center rounded-full text-foreground-subtle transition-colors hover:text-foreground"
                data-zcode-mcp-info="model-settings"
              >
                <InfoIcon className="size-3.5" aria-hidden="true" />
              </button>
            </ControlHintTooltip>
          ) : null}
          {action ? <span className="shrink-0">{action}</span> : null}
        </div>
      ) : null}
      {modelLabel ? (
        <div className={`truncate text-ui-xs text-foreground-subtle ${label ? "mt-1" : ""}`}>
          {modelLabel}
        </div>
      ) : null}
      <div className="mt-2 flex min-w-0 items-baseline gap-1.5">
        <span className="text-ui-lg font-semibold leading-none text-foreground">
          {formatRemainingPercentage(locale, remainingPercentage)}
        </span>
        {resetTime ? (
          <span className="min-w-0 truncate text-ui-sm text-foreground-subtle">{resetTime}</span>
        ) : null}
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-secondary">
        <div
          className="h-full rounded-full transition-[width] duration-500 ease-out motion-reduce:transition-none"
          style={{
            width: `${progressPercentage}%`,
            backgroundColor: progressColor,
          }}
        />
      </div>
    </div>
  );
}

function findUsageLimit(
  limits: UsageQuotaLimit[],
  type: UsageQuotaLimit["type"],
  unit: number,
  number?: number,
): UsageQuotaLimit | undefined {
  return limits.find(
    (limit) =>
      // The zai team plan returns CREDIT_LIMIT, and bigmodel returns TOKENS_LIMIT,
      // with consistent unit/number semantics. Use isSameLimitCategory to make both match equivalently.
      isSameLimitCategory(limit.type, type) &&
      limit.unit === unit &&
      (number == null || limit.number === number),
  );
}

function resolveLimitRemainingPercentage(limit: UsageQuotaLimit | undefined): number | null {
  const usedPercentage = normalizeUsagePercentage(limit?.percentage);
  if (usedPercentage !== null) {
    // The percentage of the Coding Plan quota API is the used percentage,
    // and the Plan Card belongs to the "remaining quota" view, so it needs to be reversed for display, consistent with the sidebar remaining-usage menu.
    return Math.max(0, Math.min(100, 100 - usedPercentage));
  }
  const remaining = limit?.remaining;
  const total = limit?.number;
  if (
    typeof remaining === "number" &&
    Number.isFinite(remaining) &&
    typeof total === "number" &&
    Number.isFinite(total) &&
    total > 0
  ) {
    return Math.max(0, Math.min(100, (remaining / total) * 100));
  }
  return null;
}

function normalizeUsagePercentage(value: number | undefined): number | null {
  if (value == null || !Number.isFinite(value)) {
    return null;
  }
  return Math.max(0, Math.min(100, value));
}

function formatRemainingPercentage(locale: string, value: number | null): string {
  if (value == null || !Number.isFinite(value)) {
    return "--";
  }
  return `${new Intl.NumberFormat(locale, {
    maximumFractionDigits: value >= 10 ? 0 : 1,
  }).format(Math.max(0, Math.min(100, value)))}%`;
}

function formatLimitModels(limit: UsageQuotaLimit): string {
  const modelNames = limit.usageDetails
    .map((detail) => {
      const displayName = detail.displayName?.trim();
      return formatQuotaModelDisplayName(displayName || formatModelCode(detail.modelCode.trim()));
    })
    .filter((modelName) => modelName.length > 0);
  return Array.from(new Set(modelNames)).join(" / ");
}

function formatModelCode(modelCode: string): string {
  const normalized = modelCode
    .replace(/^model:/i, "")
    .replace(/[_-]+/g, " ")
    .trim();
  return normalized || modelCode;
}
