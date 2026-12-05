// ============================================================
// The row for a settings turn
// ============================================================
// One edit via "Configure" leaves a control turn in the transcript: no user bubble, its presentation is the new run's card, and this row above the card says
// what changed - the tool row's single-line style: slider icon, "Settings adjusted", one segment per change, the time, separated by `·`.
// It is a record, not a control.

import { Fragment } from "react";
import { SlidersHorizontalIcon } from "lucide-react";
import type { WorkflowSettingsAmendMeta } from "@spark/shared/zcode-protocol-v4";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { workflowSettingsChangeSegments } from "./workflowSettingsChange.js";

export function WorkflowSettingsChangeRow({
  amend,
  at,
  providerName,
}: {
  amend: WorkflowSettingsAmendMeta;
  /** The time of the settings turn; absent means not written. */
  at?: number;
  /** providerId → provider name (the same lookup as the card's model segment); absent falls back to the bare modelId. */
  providerName?: (providerId: string) => string | undefined;
}) {
  const { intl, locale } = useSparkIntl();
  const segments = workflowSettingsChangeSegments(amend, {
    formatMessage: intl.formatMessage.bind(intl),
    ...(providerName === undefined ? {} : { providerName }),
  });
  const time =
    at === undefined
      ? undefined
      : // Time is formatted by the UI language, not the system language
        new Intl.DateTimeFormat(locale, {
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }).format(at);
  const parts = [
    intl.formatMessage({ id: "chat.toolCall.workflow.settingsChange.kind" }),
    ...segments,
    ...(time === undefined ? [] : [time]),
  ];
  return (
    <div
      className="flex min-w-0 items-center gap-2 py-0.5 text-ui-base text-foreground-subtle"
      data-testid="workflow-settings-change-row"
    >
      <SlidersHorizontalIcon aria-hidden className="size-4 shrink-0" />
      <span className="flex min-w-0 flex-wrap items-center gap-x-2">
        {parts.map((part, index) => (
          <Fragment key={index}>
            {index > 0 ? (
              <span aria-hidden className="text-foreground-subtlest">
                ·
              </span>
            ) : null}
            <span
              className={
                index === 0
                  ? "font-medium"
                  : index === parts.length - 1 && time !== undefined
                    ? "text-foreground-subtlest tabular-nums"
                    : undefined
              }
            >
              {part}
            </span>
          </Fragment>
        ))}
      </span>
    </div>
  );
}
