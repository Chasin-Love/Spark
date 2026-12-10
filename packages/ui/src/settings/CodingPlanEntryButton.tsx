import type { ComponentProps } from "react";
import type { Button } from "@/components/ui/button.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useOptionalCodingPlanUpgradeDialog } from "@/settings/CodingPlanUpgradeDialogProvider.js";

export function useCodingPlanEntryGate() {
  const dialog = useOptionalCodingPlanUpgradeDialog();
  const { intl } = useSparkIntl();
  const status = dialog?.inventory?.status ?? "ready";
  const label =
    status === "ready"
      ? undefined
      : intl.formatMessage({
          id: status === "loading" ? "purchase.entry.loading" : "purchase.entry.retry",
        });
  return { status, label, retry: dialog?.inventory?.retry };
}

/**
 * Vendor upsell entry points (Upgrade, Renew, Buy plan) are removed in Spark: vendor, your own key and
 * local models are equal, so no vendor purchase button is shown anywhere this component is used.
 */
export function CodingPlanEntryButton(_props: ComponentProps<typeof Button> & { bypassGate?: boolean }) {
  return null;
}
