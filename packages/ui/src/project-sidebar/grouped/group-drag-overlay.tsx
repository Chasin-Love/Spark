import type { SparkGroupedTaskViewNode } from "@/project-sidebar/grouped/types.js";
import type { CSSProperties } from "react";

import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { TaskGroupColorMark } from "@/project-sidebar/grouped/colors.js";
import { getTaskGroupDisplayTitle } from "@/project-sidebar/grouped/group-title.js";

type GroupNode = Extract<SparkGroupedTaskViewNode, { type: "group" }>;

function GroupDragOverlay({
  node,
  className,
  style,
}: {
  node: GroupNode;
  className?: string;
  style?: CSSProperties;
}) {
  const { intl } = useSparkIntl();
  // cron uses a `cron` placeholder name in the storage layer; the drag overlay used to bypass the localization logic of the ordinary header,
  // so dragging flashed from "定时任务" (Scheduled tasks) back to the internal value. All three header kinds now go through the same title formatting entry.
  const displayTitle = getTaskGroupDisplayTitle(node.group, {
    cron: intl.formatMessage({ id: "taskGroup.cronGroupName" }),
    offPeak: intl.formatMessage({ id: "offPeak.sidebar.groupTitle" }),
  });

  return (
    <div className={className} style={style}>
      <div className="pointer-events-none flex h-8 cursor-grabbing items-center gap-1 rounded-lg border border-border bg-background pl-1.5 pr-1 text-ui-base text-foreground shadow-lg">
        <TaskGroupColorMark color={node.group.color} />
        <span className="min-w-0 flex-1 truncate px-1">{displayTitle}</span>
        <span className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-full bg-tag/50 px-1.5 py-0.5 text-ui-sm font-medium leading-none text-foreground-subtle">
          {node.tasks.length}
        </span>
      </div>
    </div>
  );
}

export { GroupDragOverlay };
