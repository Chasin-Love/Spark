import { useSparkIntl } from "@/i18n/IntlProvider.js";

/**
 * A line of meta info at the top of a tool card body: a faint label + monospace value (source filename, run id...), optionally with a faint note.
 * `marker` lands as `data-workflow-card-<marker>="true"`, so tests and styles find the row by it; `flag` lands as
 * `data-workflow-card-<marker>-<flag>="true"`, stating an extra fact that holds for this row.
 */
export function WorkflowCardMetaLine({
  marker,
  label,
  value,
  title,
  note,
  flag,
}: {
  marker: string;
  label: string;
  value: string;
  title?: string;
  note?: string;
  flag?: string;
}) {
  return (
    <p
      className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-ui-sm"
      {...{ [`data-workflow-card-${marker}`]: "true" }}
      {...(flag === undefined ? {} : { [`data-workflow-card-${marker}-${flag}`]: "true" })}
    >
      <span className="shrink-0 text-foreground-subtlest">{label}</span>
      <span className="min-w-0 truncate font-mono text-foreground-subtle" title={title ?? value}>
        {value}
      </span>
      {note === undefined ? null : (
        <span className="shrink-0 text-foreground-subtlest">· {note}</span>
      )}
    </p>
  );
}

/**
 * The lineage inside a revision row's card body:
 * "Amending run X" - which run this card amends. `runId` is read from the AmendWorkflow input (`run_id`),
 * the same read rule as the confirmation window; a CreateWorkflow row has no such input, so the card body has no such line.
 *
 * `scriptInherited`: this revision omitted the script and reused the predecessor's ("Keeping the predecessor's script"),
 * and the line adds "script unchanged" at the end - the card has no script to collapse, and omitting the script is exactly the point of this call.
 */
export function WorkflowAmendsLine({
  runId,
  scriptInherited = false,
}: {
  runId: string;
  scriptInherited?: boolean;
}) {
  const { intl } = useSparkIntl();
  return (
    <WorkflowCardMetaLine
      marker="amends"
      label={intl.formatMessage({ id: "chat.toolCall.workflow.amend.amends" })}
      value={runId}
      {...(scriptInherited
        ? {
            note: intl.formatMessage({ id: "chat.toolCall.workflow.amend.scriptUnchanged" }),
            flag: "script-inherited",
          }
        : {})}
    />
  );
}
