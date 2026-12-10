import designIconUrl from "@/assets/plugin-icons/design.png";
import documentsIconUrl from "@/assets/plugin-icons/documents.png";
import imageSearchIconUrl from "@/assets/plugin-icons/image-search.png";
import pdfIconUrl from "@/assets/plugin-icons/pdf.png";
import pluginCreatorIconUrl from "@/assets/plugin-icons/plugin-creator.png";
import presentationsIconUrl from "@/assets/plugin-icons/presentations.png";
import spreadsheetsIconUrl from "@/assets/plugin-icons/spreadsheets.png";
import visualizeIconUrl from "@/assets/plugin-icons/visualize.png";
import { isTrustedImageUrl } from "@/lib/trustedImageUrl.js";

const OFFICIAL_PLUGIN_ICON_BY_ID: Readonly<Record<string, string>> = {
  "design@spark-plugins-official": designIconUrl,
  "documents@spark-plugins-official": documentsIconUrl,
  "image-search@spark-plugins-official": imageSearchIconUrl,
  "pdf@spark-plugins-official": pdfIconUrl,
  "plugin-creator@spark-plugins-official": pluginCreatorIconUrl,
  "presentations@spark-plugins-official": presentationsIconUrl,
  "spreadsheets@spark-plugins-official": spreadsheetsIconUrl,
  "visualize@spark-plugins-official": visualizeIconUrl,
  // LEGACY COMPAT: records written before the marketplace rename still resolve their icons.
  "design@spark-plugins-official": designIconUrl,
  "documents@spark-plugins-official": documentsIconUrl,
  "image-search@spark-plugins-official": imageSearchIconUrl,
  "pdf@spark-plugins-official": pdfIconUrl,
  "plugin-creator@spark-plugins-official": pluginCreatorIconUrl,
  "presentations@spark-plugins-official": presentationsIconUrl,
  "spreadsheets@spark-plugins-official": spreadsheetsIconUrl,
  "visualize@spark-plugins-official": visualizeIconUrl,
};

const TRUSTED_BUNDLED_PLUGIN_ICONS = new Set(Object.values(OFFICIAL_PLUGIN_ICON_BY_ID));

/** Resolves the client's own icon by the full identity, so the store, candidates and messages do not each keep their own exceptions. */
export function resolvePluginIconSource(
  pluginId: string | undefined,
  icon?: string,
): string | undefined {
  if (pluginId) {
    const bundledIcon = OFFICIAL_PLUGIN_ICON_BY_ID[pluginId];
    if (bundledIcon) return bundledIcon;
  }
  return isTrustedImageUrl(icon) ? icon : undefined;
}

/** The Session projection has already done the identity matching; only fixed packaged assets pass, and no arbitrary local URL is let through. */
export function isTrustedPluginIconSource(icon: string | undefined): icon is string {
  return Boolean(icon && TRUSTED_BUNDLED_PLUGIN_ICONS.has(icon)) || isTrustedImageUrl(icon);
}
