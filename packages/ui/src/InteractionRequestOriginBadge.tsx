import type { SparkInteractionRequestOrigin } from "@spark/shared";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

export function InteractionRequestOriginBadge({
  className,
  origin,
}: {
  className?: string;
  origin?: SparkInteractionRequestOrigin;
}) {
  const { intl } = useSparkIntl();
  if (origin?.kind !== "subagent") {
    return null;
  }

  // The description names which sub-agent is asking (a dynamic workflow sub-agent is `<name> (<siteId>@<ordinal>)`,
  // docs/dynamic-workflow/launch.md "Permissions inside a run"); the source description wraps and shows in full.
  const description = origin.description?.trim();
  const label = description
    ? intl.formatMessage({ id: "chat.interactionOrigin.subagent.named" }, { description })
    : intl.formatMessage({ id: "chat.interactionOrigin.subagent" });
  const title = !origin.agentType
    ? label
    : description
      ? intl.formatMessage(
          { id: "chat.interactionOrigin.subagent.titleNamed" },
          { agentType: origin.agentType, description },
        )
      : intl.formatMessage(
          { id: "chat.interactionOrigin.subagent.title" },
          { agentType: origin.agentType },
        );

  return (
    <span
      title={title}
      data-interaction-origin-badge="subagent"
      className={cn(
        "block w-full min-w-0 basis-full whitespace-normal [overflow-wrap:anywhere] text-ui-base font-normal text-foreground-subtle",
        className,
      )}
    >
      {/* Full wrapping keeps long names from being clipped, and a continuous instance identifier must not push out a narrow-screen container. */}
      {label}
    </span>
  );
}
