import { buildPluginMentionMarkdown } from "@/mentions/mentionMarkdown.js";
import { resolveItemDisplayName, type StorePluginItem } from "@/settings/pluginStoreListing.js";
import type { ComposerMentionPrefill } from "@/store/sparkSessionStoreTypes.js";

export function buildPluginStoreTryMention({
  item,
  locale,
}: {
  item: StorePluginItem;
  locale: string;
}): ComposerMentionPrefill {
  const label = resolveItemDisplayName(item, locale);
  return {
    id: `plugin:${item.id}`,
    category: "plugins",
    label,
    value: item.id,
    markdown: buildPluginMentionMarkdown(label, item.id),
    data: {
      pluginId: item.id,
      ...(item.listing?.icon ? { icon: item.listing.icon } : {}),
    },
  };
}

/**
 * The Plugin store trial and the Composer @ Picker share the same canonical reference carrier.
 * The example prompt is only an editable draft body right after the reference, and creates no second Plugin selection state.
 */
export function buildPluginStoreTryPrompt({
  item,
  locale,
  prompt,
}: {
  item: StorePluginItem;
  locale: string;
  prompt: string;
}): string {
  const pluginMention = buildPluginStoreTryMention({ item, locale }).markdown;
  const normalizedPrompt = prompt.trim();
  return normalizedPrompt ? `${pluginMention} ${normalizedPrompt}` : pluginMention;
}
