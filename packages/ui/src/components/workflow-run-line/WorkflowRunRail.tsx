import { SidebarNativeTooltip } from "@/ControlHintTooltip.js";
// The mini rail of a workflow run (docs/dynamic-workflow/presentation.md "The sidebar run line"): 6px lights laid out
// in declaration order, with 6x1px rail segments between them - segments the control flow walked use a strong color, and a double segment is drawn between two parallel stations; beyond six stations it folds to
// the running station +/-2 with a "+n" tail. The sidebar run row and the task island's run row share this one component: a run looks the same in both places.
import { cn } from "@/components/lib/utils.js";
import { STATUS_DOT } from "@/components/workflow-graph/run-status-presentation.js";
import type { WorkflowRunRail as WorkflowRunRailModel } from "@/lib/workflowRunLine.js";

export interface WorkflowRunRailIntl {
  formatMessage: (desc: { id: string }, values?: Record<string, string>) => string;
}

const TRACE_FAINT = "var(--color-workflow-trace)";
const TRACE_STRONG = "var(--color-workflow-trace-strong)";

export function WorkflowRunRail({
  rail,
  intl,
}: {
  rail: WorkflowRunRailModel;
  intl: WorkflowRunRailIntl;
}) {
  if (rail.implicit) {
    return (
      <span
        data-workflow-run-rail="true"
        data-implicit="true"
        className="flex shrink-0 items-center"
      >
        <span aria-hidden="true" className={cn("size-1.5 rounded-full", STATUS_DOT.running)} />
      </span>
    );
  }
  return (
    <span data-workflow-run-rail="true" className="flex shrink-0 items-center">
      {rail.stations.map((station, index) => (
        <span key={`${station.name}:${index}`} className="flex items-center">
          {index > 0 ? (
            station.twin === true ? (
              // Double segment: this station ran in parallel with the previous one; the control flow did not walk from that station to this one. Two 1px lines 2px apart
              // (4px container, one line against the top and one against the bottom); width and ink rules are exactly the same as a normal segment.
              <span
                aria-hidden="true"
                data-rail-segment={station.reached ? "strong" : "faint"}
                data-rail-twin="true"
                className="flex h-1 w-1.5 flex-col justify-between"
              >
                <span
                  className="h-px w-full"
                  style={{ backgroundColor: station.reached ? TRACE_STRONG : TRACE_FAINT }}
                />
                <span
                  className="h-px w-full"
                  style={{ backgroundColor: station.reached ? TRACE_STRONG : TRACE_FAINT }}
                />
              </span>
            ) : (
              <span
                aria-hidden="true"
                data-rail-segment={station.reached ? "strong" : "faint"}
                className="h-px w-1.5"
                style={{ backgroundColor: station.reached ? TRACE_STRONG : TRACE_FAINT }}
              />
            )
          ) : null}
          {station.hole === undefined ? (
            <SidebarNativeTooltip>
              <span
                aria-hidden="true"
                data-rail-station={station.status}
                title={station.name}
                className={cn("size-1.5 rounded-full", STATUS_DOT[station.status])}
              />
            </SidebarNativeTooltip>
          ) : (
            // A hole (docs/dynamic-workflow/presentation.md "Holes on the timeline", "The sidebar"):
            // a dashed 6px light, warning color while waiting. Once completed it becomes a normal station and this branch is no longer walked.
            <SidebarNativeTooltip>
              <span
                aria-hidden="true"
                data-rail-station={station.status}
                data-rail-hole={station.hole}
                title={station.name}
                className={cn(
                  "size-1.5 rounded-full border border-dashed bg-transparent",
                  station.hole === "waiting" ? "border-warning" : "border-foreground-subtlest",
                )}
              />
            </SidebarNativeTooltip>
          )}
        </span>
      ))}
      {rail.hidden > 0 ? (
        <span className="ml-1 text-ui-xs leading-none text-foreground-subtlest">
          {intl.formatMessage(
            { id: "taskList.workflowRun.moreStations" },
            { count: String(rail.hidden) },
          )}
        </span>
      ) : null}
    </span>
  );
}
