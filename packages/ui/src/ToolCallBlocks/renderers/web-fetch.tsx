import { useMemo } from "react";
import { GlobeIcon } from "lucide-react";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { ToolLayout } from "@/ToolCallBlocks/ToolLayout.js";
import type { ToolCallBlockRenderContext } from "@/ToolCallBlocks/shared.js";

// Inline JSX would give the memoized ToolLayout a new reference every render; the icon is reused and the title rebuilds only when the URL changes.
const WEB_FETCH_ICON = <GlobeIcon className="size-4 shrink-0" />;

export function getWebFetchPrimaryText(input: unknown): string {
  // The fetch target and the extraction ask are different facts; prompt must not substitute for URL, or sharing and approval would hide the target address.
  if (!input || typeof input !== "object" || Array.isArray(input)) return "";
  const url = (input as Record<string, unknown>).url;
  return typeof url === "string" ? url.trim() : "";
}

export function WebFetchToolCallBlock(context: ToolCallBlockRenderContext) {
  const { intl } = useSparkIntl();
  const { toolCall } = context.toolCallNode;
  const url = getWebFetchPrimaryText(toolCall.input);
  const primaryText = useMemo(() => <span className="min-w-0 truncate">{url}</span>, [url]);
  return (
    <ToolLayout
      toolId={toolCall.toolId}
      icon={WEB_FETCH_ICON}
      showIcon={context.showIcon !== false}
      canToggle={false}
      kindLabel={
        context.kindLabelOverride ??
        intl.formatMessage({
          id: context.isRunning ? "chat.toolCall.webFetch.fetching" : "chat.toolCall.kind.webFetch",
        })
      }
      primaryText={primaryText}
      statusLabel={context.statusLabel}
      showFailureStatus={toolCall.status === "failed"}
      statusTooltip={toolCall.status === "failed" ? context.errorText : undefined}
      isRunning={context.isRunning}
      title={url || undefined}
      content={null}
    />
  );
}
