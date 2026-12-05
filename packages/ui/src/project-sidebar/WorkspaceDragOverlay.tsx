import { Cloud, Folder } from "lucide-react";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useSourceServerDisplayNames } from "@/hooks/useSourceServerDisplayNames.js";
import { formatRemoteDeviceName } from "@/lib/remoteConnectionPresentation.js";
import { getWorkspaceSourceServerId } from "@/conversation-workspace-target/sourceIdentity.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";

export function WorkspaceDragOverlay({
  tab,
  width,
  sourceDisplayName,
}: {
  tab: WorkspaceTabState;
  width: number | null;
  sourceDisplayName?: string;
}) {
  const { intl } = useSparkIntl();
  const names = useSourceServerDisplayNames();
  const sourceId = getWorkspaceSourceServerId(tab);
  const deviceName =
    formatRemoteDeviceName(
      tab.remoteTarget,
      sourceDisplayName ?? (sourceId ? names.get(sourceId) : undefined),
    ) ?? intl.formatMessage({ id: "workspaceSidebar.remoteProject" });
  const isRemote = Boolean(tab.remoteSessionId || tab.remoteTarget || tab.workspaceIdentity);
  return (
    <div
      data-testid="workspace-drag-overlay"
      className="pointer-events-none flex cursor-grabbing items-center rounded-lg border border-border bg-background text-ui-base text-foreground shadow-lg h-8 px-2.5 gap-2 [&_svg]:pointer-events-none [&_svg]:size-3.5 [&_svg]:shrink-0"
      style={width ? { width } : undefined}
    >
      {/* Bugfix: the project list icon sits inside a Button, and at runtime the button's SVG rule shrinks it to 14px;
          after the overlay leaves the Button it no longer inherits that rule, so the same size is used explicitly, to avoid an enlarged preview icon. */}
      {isRemote ? (
        <Cloud className="size-3.5 shrink-0 text-foreground-subtle" />
      ) : (
        <Folder className="size-3.5 shrink-0 text-foreground-subtle" />
      )}
      <span className="min-w-0 flex-1 truncate px-1">{tab.label}</span>
      {isRemote ? (
        <span
          data-workspace-drag-device
          className="max-w-24 shrink-0 truncate rounded-sm px-1 text-ui-xs text-remote-foreground-muted"
        >
          {deviceName}
        </span>
      ) : null}
    </div>
  );
}
