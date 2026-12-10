import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
  OFFICIAL_PLUGIN_DEFINITIONS,
} from "../../../apps/spark-cli/packages/bootstrap/src/app/official-plugin-definitions.js";
import { DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS as SHARED_DEFAULT_ENABLED } from "../../../packages/shared/src/plugin-marketplaces.js";
import { resolveOpenTabLauncherItemIds } from "../src/app-shell/animatedSidePanePanelModel.js";

// He ruled the Sites plugin out (publish-to-vendor-server only): it must not ship,
// not list, not default-enable, and not offer a launcher entry. Real imports/calls.
describe("Sites plugin is removed from shipping surfaces", () => {
  it("no official plugin definition named zcode-site (real import)", () => {
    expect(OFFICIAL_PLUGIN_DEFINITIONS.map((d) => d.name)).not.toContain("zcode-site");
  });
  it("bootstrap default-enabled set has no zcode-site (real import)", () => {
    for (const id of DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS) expect(id).not.toMatch(/^zcode-site@/);
  });
  it("shared default-enabled set has no zcode-site (real import)", () => {
    for (const id of SHARED_DEFAULT_ENABLED) expect(id).not.toMatch(/^zcode-site@/);
  });
  it("open-tab launcher never offers a sites entry (real call)", () => {
    const ids = resolveOpenTabLauncherItemIds({
      developerToolsEnabled: true,
      hasReviewTab: false,
      canOpenSelectionSideConversation: true,
      canOpenSites: true,
      supportsEmbeddedBrowser: true,
    } as Parameters<typeof resolveOpenTabLauncherItemIds>[0]);
    expect(ids).not.toContain("sites");
  });
  it("en-US locale drops the sites launcher strings (source wiring check, weaker)", () => {
    const src = readFileSync("packages/ui/src/i18n/locales/en-US.ts", "utf-8");
    expect(src).not.toContain('"sidePane.sites"');
    expect(src).not.toContain('"sidePane.launcher.sites"');
  });
  it("bundle and asset lists carry no zcode-site (source wiring check, weaker)", () => {
    for (const f of [
      "packages/server/src/remote/sparkAgentOfficialPluginAssets.ts",
      "packages/desktop/scripts/prepare-agent-node-bundle.mjs",
      "apps/spark-cli/packages/cli/scripts/sea-official-plugin-assets.mjs",
    ]) {
      expect(readFileSync(f, "utf-8"), f).not.toMatch(/zcode-site/);
    }
  });
});
