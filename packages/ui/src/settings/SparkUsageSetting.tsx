import { useCallback, useEffect, useState } from "react";
import type { SparkUsageSummary } from "@spark/shared";
import { Button } from "@/components/ui/button.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";

/** Cost text for one row. An unknown price is shown as a dash, never as 0 and never at a guessed price. */
export function formatUsageCost(costUsd: number | null, unpricedCalls: number): string {
  if (costUsd === null) return "-";
  const text = `$${costUsd.toFixed(costUsd < 0.01 && costUsd > 0 ? 4 : 2)}`;
  return unpricedCalls > 0 ? `${text}+` : text;
}

/**
 * v116 item 36: cost text for a free / local row. It is an estimate at the official API price, never real spending.
 * No known official price: tokens only.
 */
export function formatEstimatedCost(estimatedUsd: number | null | undefined): string {
  if (typeof estimatedUsd !== "number") return "tokens only (no official price known)";
  const text = `$${estimatedUsd.toFixed(estimatedUsd < 0.01 && estimatedUsd > 0 ? 4 : 2)}`;
  return `estimated ${text} at official price, you paid 0`;
}

/** Spark "Model usage": what every model call used, from the local ledger. Read only, nothing leaves the machine. */
export function SparkUsageSetting() {
  const { intl } = useSparkIntl();
  const platform = usePlatform();
  const [summary, setSummary] = useState<SparkUsageSummary | null>(null);
  const supported = !!platform.getSparkUsageSummary;

  const load = useCallback(() => {
    if (!platform.getSparkUsageSummary) return;
    platform
      .getSparkUsageSummary()
      .then(setSummary)
      .catch(() => setSummary({ ledgerPath: "", rows: [], empty: true, warnings: [] }));
  }, [platform]);

  useEffect(load, [load]);

  if (!supported) return null;
  const label = intl.formatMessage({ id: "settings.sparkUsage" });
  const rows = (summary?.rows ?? []).slice(0, 60);

  return (
    <>
      <SettingsRow
        searchId="settings.sparkUsage"
        label={label}
        description={intl.formatMessage({ id: "settings.sparkUsageDescription" })}
        control={
          <Button variant="outline" size="sm" onClick={load}>
            {intl.formatMessage({ id: "settings.sparkUsageRefresh" })}
          </Button>
        }
      />
      <div className="px-4 pb-3 text-xs" data-testid="spark-usage-table">
        {summary && summary.warnings.length > 0 ? (
          <div className="mb-2 rounded-md border border-popover-border p-2" data-testid="spark-usage-warnings">
            <p className="font-medium">{intl.formatMessage({ id: "settings.sparkUsageWarnings" })}</p>
            <ul className="list-disc pl-4 text-muted-foreground">
              {summary.warnings.map((w) => (
                <li key={`${w.scope}|${w.level}`}>{w.message}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {summary && summary.empty ? (
          <p className="text-muted-foreground">{intl.formatMessage({ id: "settings.sparkUsageEmpty" })}</p>
        ) : (
          <table className="w-full text-left">
            <thead>
              <tr className="text-muted-foreground">
                <th>{intl.formatMessage({ id: "settings.sparkUsageColDay" })}</th>
                <th>{intl.formatMessage({ id: "settings.sparkUsageColModel" })}</th>
                <th>{intl.formatMessage({ id: "settings.sparkUsageColCalls" })}</th>
                <th>{intl.formatMessage({ id: "settings.sparkUsageColIn" })}</th>
                <th>{intl.formatMessage({ id: "settings.sparkUsageColOut" })}</th>
                <th>{intl.formatMessage({ id: "settings.sparkUsageColCost" })}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.day}|${r.provider}|${r.model}`}>
                  <td>{r.day}</td>
                  <td>{`${r.provider}/${r.model}`}</td>
                  <td>{r.calls}</td>
                  <td>{r.inputTokens}</td>
                  <td>{r.outputTokens}</td>
                  <td title={r.estimateBasis ?? undefined}>
                    {r.costUsd === 0 || (r.costUsd === null && "estimatedUsd" in r)
                      ? formatEstimatedCost(r.estimatedUsd)
                      : formatUsageCost(r.costUsd, r.unpricedCalls)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {summary?.ledgerPath ? (
          <p className="mt-2 text-muted-foreground">
            {intl.formatMessage({ id: "settings.sparkUsageFile" })} {summary.ledgerPath}
          </p>
        ) : null}
      </div>
    </>
  );
}
