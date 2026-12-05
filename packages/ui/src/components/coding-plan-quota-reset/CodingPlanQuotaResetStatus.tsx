import { CheckIcon, LoaderCircle } from "lucide-react";
import type { CodingPlanResetType } from "@spark/shared";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { CodingPlanQuotaResetUiStatus } from "@/lib/codingPlanQuotaResetUi.js";

/**
 * Auto-reset notice content (display only), for the composer quota entry's controlled tooltip:
 * - processing: spinner + "Resetting 5-hour/weekly quota..."
 * - completed: green check + "5-hour/weekly quota reset"
 * role="status" makes screen readers announce state changes.
 */
export function CodingPlanQuotaResetStatusContent({
  status,
  resetType = "FIVE_HOUR",
}: {
  status: CodingPlanQuotaResetUiStatus;
  resetType?: CodingPlanResetType;
}) {
  const { intl } = useSparkIntl();

  if (status === "processing") {
    return (
      <span role="status" className="inline-flex items-center gap-1.5 text-ui-base">
        <LoaderCircle
          className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
        <span>
          {intl.formatMessage({
            id:
              resetType === "WEEK"
                ? "codingPlan.quotaReset.processingWeek"
                : "codingPlan.quotaReset.processing",
          })}
        </span>
      </span>
    );
  }

  return (
    <span role="status" className="inline-flex items-center gap-1.5 text-ui-base text-success">
      <CheckIcon
        className="size-3.5 shrink-0 animate-in zoom-in-75 motion-reduce:animate-none"
        aria-hidden="true"
      />
      <span>
        {intl.formatMessage({
          id:
            resetType === "WEEK" ? "codingPlan.quotaReset.doneWeek" : "codingPlan.quotaReset.done",
        })}
      </span>
    </span>
  );
}
