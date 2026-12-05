import recommendedPluginsConfig from "@/settings/recommendedPlugins.json" with { type: "json" };

// The client-curated "Recommended" area has been taken offline (product decision: the personal segment no longer pins a curated list);
// only the default market id is kept here - it is the default personal market besides the official one, and multiple views use it to judge ownership.
// If the curated list needs to be restored, the full selectRecommendedPlugins implementation is in git history.

/** Default market id: the UI shows this market by default, and matches recommended plugins on that basis. */
export const DEFAULT_MARKETPLACE_ID = (recommendedPluginsConfig as { marketplace: string })
  .marketplace;
