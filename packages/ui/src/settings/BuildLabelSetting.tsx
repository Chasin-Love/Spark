import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { SettingsRow } from "@/settings/SettingsPageParts.js";
import { SPARK_BUILD_LABEL } from "@/lib/sparkBuildLabel.js";

/** Read-only line that names the package this window came from. */
export function BuildLabelSetting() {
  const { intl } = useSparkIntl();
  return (
    <SettingsRow
      searchId="settings.buildLabel"
      label={intl.formatMessage({ id: "settings.buildLabel" })}
      description={`${intl.formatMessage({ id: "settings.buildLabelDescription" })} Which network switches are on is written to network-state.txt in your .spark\\v2 folder at each start.`}
      control={<span className="text-sm text-muted-foreground select-text">{SPARK_BUILD_LABEL}</span>}
    />
  );
}
