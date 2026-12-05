import { useMemo } from "react";
import { SPARK_PLUGIN_MENTION_ERROR_CODES } from "@spark/shared";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { resolveLocalizedText } from "@/extension-slots/domain/slotSelectors.js";
import { useComposerMentionSlot } from "@/extension-slots/adapters/useComposerMentionSlot.js";
import type { ComposerMentionSlotProps } from "@/extension-slots/contract.js";
import type { MentionResultGroup } from "@/mentions/mentionSearch.js";
import type { MentionItem } from "@/mentions/mentionTypes.js";

/**
 * Plugin groups for the `@` panel (docs/plugins/extension-host.md §16.6), used as a candidate source by mentions/MentionPlugin:
 * one group per composer.mention entry,
 * placed after the built-in groups, always showing the group name. Candidates are provided by the plugin per query and are not filtered again here;
 * once selected, a mention block of the extensions category is inserted, serialized as the original insertText (the CLI receives plain text).
 */
export function useExtensionMentionGroups(
  props: ComposerMentionSlotProps,
): MentionResultGroup<MentionItem>[] {
  const { intl, locale } = useSparkIntl();
  const groups = useComposerMentionSlot(props);
  return useMemo(
    () =>
      groups.map((group) => {
        const seen = new Set<string>();
        return {
          id: `extension:${group.itemId}`,
          title: resolveLocalizedText(group.title, locale) || group.pluginName,
          showHeader: true,
          // Candidate ids only mean something within a plugin: for duplicate ids in the same group keep only the first, since the panel locates rows by id.
          items: group.items.flatMap((item): MentionItem[] => {
            if (seen.has(item.id)) return [];
            seen.add(item.id);
            return [
              {
                id: `ext:${group.itemId}:${item.id}`,
                category: "extensions",
                label: item.label,
                description: item.description ?? "",
                value: item.id,
                markdown: item.insertText,
                ...(item.icon ? { data: { icon: item.icon } } : {}),
              },
            ];
          }),
          loading: group.state === "loading",
          errorText: null,
          // A failure shows only one muted hint line inside the group, not the red background of an error row (DESIGN.md "Extension slots").
          noticeText:
            group.state === "stopped"
              ? intl.formatMessage({ id: "extensions.launcher.stopped" })
              : group.state === "error"
                ? intl.formatMessage({
                    id:
                      group.errorCode === SPARK_PLUGIN_MENTION_ERROR_CODES.toolDenied
                        ? "extensions.mention.denied"
                        : "extensions.mention.failed",
                  })
                : null,
          emptyText: "",
        };
      }),
    [groups, intl, locale],
  );
}
