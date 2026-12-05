import { resolveExtensionIcon } from "@/extension-slots/components/extensionIcons.js";
import type { MentionItem } from "@/mentions/mentionTypes.js";

/** Plugin composer.mention candidate row: allowlisted icon + title + description, at the same density as skills rows (DESIGN.md "Extension slots"). */
export function ExtensionMentionOptionContent({ item }: { item: MentionItem }) {
  const Icon = resolveExtensionIcon(item.data?.icon);
  return (
    <span className="min-w-0 flex flex-1 items-center gap-2">
      <Icon className="size-3.5 shrink-0 text-foreground" aria-hidden />
      <span className="min-w-0 max-w-1/2 shrink-0 truncate whitespace-nowrap text-ui-base font-medium text-foreground">
        {item.label}
      </span>
      <span className="min-w-0 truncate text-ui-xs text-foreground-subtlest">
        {item.description}
      </span>
    </span>
  );
}
