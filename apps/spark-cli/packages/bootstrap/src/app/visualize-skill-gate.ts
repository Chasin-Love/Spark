import { SPARK_OFFICIAL_PLUGIN_MARKETPLACE, type SkillRoot } from "@spark/contracts";

const VISUALIZE_PLUGIN_ID = `visualize@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}`;

export function filterVisualizeSkillRoots(
  roots: readonly SkillRoot[],
  includeVisualize = false,
): SkillRoot[] {
  // A built-in plugin enabled by default once had terminal sessions discover visualize too, but a terminal has no inline-view host.
  // Only official-plugin identities are filtered, avoiding collateral damage to same-named user/project custom skills; the protocol entry keeps it explicitly.
  return roots.filter((root) => includeVisualize || root.pluginId !== VISUALIZE_PLUGIN_ID);
}
