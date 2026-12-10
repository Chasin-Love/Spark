/**
 * External contract of office-runtime: how the built-in document plugins (documents / pdf / presentations / spreadsheets) declare
 * the viewer panel, and what is guaranteed to be produced after running `node ../office-runtime/scripts/build.mjs` in the plugin root directory.
 * For the runtime contract of the panel and MCP tools see src/contract.ts and src/CONTRACT.md.
 */
import type { DocKind } from "#office/contract.ts";

export type { DocKind };

/** The "office" field in the plugin package.json: the panel title and the formats this plugin opens. */
export interface OfficePluginConfig {
  title: { en: string; "zh-CN": string };
  kinds: readonly DocKind[];
}

/**
 * Artifacts that must exist under the plugin root after the build. Official seed, SEA, desktop packaging and remote assets all treat them as required assets,
 * and missing any one makes the plugin incomplete.
 */
export const OFFICE_RUNTIME_OUTPUTS = [
  "dist/server.mjs",
  "dist/ui/assets.json",
  "dist/ui/panel.html",
] as const;

export interface OfficeRuntimeContract {
  /** The panel config declared by the plugin; the plugin name is taken from its .forge-plugin/plugin.json and decides the MCP service and the ui:// resource address. */
  config: OfficePluginConfig;
  /** Files the build guarantees to produce, relative to the plugin root. */
  outputs: typeof OFFICE_RUNTIME_OUTPUTS;
}
