import type { SparkPluginReferenceCatalogEntry } from "@spark/shared";
import { buildPluginMentionMarkdown } from "@/mentions/mentionMarkdown.js";
import type { ComposerMentionPrefill } from "@/store/sparkSessionStoreTypes.js";

export interface DraftSuggestedPromptPluginReference {
  stableId: string;
  label: string;
}

export interface DraftSuggestedPromptPrefill {
  text: string;
  mention?: ComposerMentionPrefill;
  pluginUnavailable?: true;
}

export function buildDraftSuggestedPluginMention(
  plugin: DraftSuggestedPromptPluginReference,
  icon?: string,
): ComposerMentionPrefill {
  const markdown = buildPluginMentionMarkdown(plugin.label, plugin.stableId);
  return {
    id: `plugin:${plugin.stableId}`,
    category: "plugins",
    label: plugin.label,
    value: plugin.stableId,
    markdown,
    data: {
      pluginId: plugin.stableId,
      ...(icon ? { icon } : {}),
    },
  };
}

export async function buildDraftSuggestedPromptPrefill({
  prompt,
  plugin,
  loadPluginCatalog,
  onCatalogError,
}: {
  prompt: string;
  plugin?: DraftSuggestedPromptPluginReference;
  loadPluginCatalog: () => Promise<readonly SparkPluginReferenceCatalogEntry[]>;
  onCatalogError?: (error: unknown) => void;
}): Promise<DraftSuggestedPromptPrefill> {
  const text = prompt.trim();
  if (!plugin) {
    return { text };
  }

  let catalog: readonly SparkPluginReferenceCatalogEntry[];
  try {
    catalog = await loadPluginCatalog();
  } catch (error) {
    onCatalogError?.(error);
    return { text };
  }

  const entry = catalog.find(
    (candidate) => candidate.pluginId === plugin.stableId,
  );
  // Bug cause: missing and disabled previously shared the silent degradation branch with conflict, so the call layer could not distinguish states that need to be told to the user.
  // No entry in the catalog means the current workspace has not installed it, so there is no need to launch another set of install-state queries.
  if (!entry || !entry.enabled) {
    return { text, pluginUnavailable: true };
  }
  if (entry.conflictingPluginIds.length > 0) {
    return { text };
  }

  const mention = buildDraftSuggestedPluginMention(plugin, entry.icon);
  const markdown = mention.markdown;

  return {
    text: text ? `${markdown} ${text}` : markdown,
    mention,
  };
}
