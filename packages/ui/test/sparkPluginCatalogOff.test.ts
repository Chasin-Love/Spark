import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_PLUGIN_MARKETPLACES,
  SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  isInertMarketplaceSource,
  isSparkCatalogOff,
  shouldShowMarketplaceRefreshFailure,
} from "@spark/shared";
import { resolveMarketplaceDisplayName } from "@/settings/pluginSourceLabel.js";
import { createPluginManagementStore } from "@/store/pluginManagementStore.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const inert = { id: SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID, source: "http://127.0.0.1:9/x.json" };

describe("Spark plugin catalog switched off", () => {
  it("detects the inert source and not a real one", () => {
    expect(isInertMarketplaceSource(inert.source)).toBe(true);
    expect(isInertMarketplaceSource("https://example.com/m.json")).toBe(false);
    expect(isInertMarketplaceSource("anthropics/claude-plugins-official")).toBe(false);
    expect(DEFAULT_PLUGIN_MARKETPLACES.map((m) => m.id)).not.toContain("claude-plugins-official");
    expect(isSparkCatalogOff([inert])).toBe(true);
    expect(isSparkCatalogOff([{ ...inert, source: "https://example.com/m.json" }])).toBe(false);
    expect(isSparkCatalogOff([])).toBe(false);
    // the real summary carries the source as a JSON object
    const asObject = { id: SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID, source: { source: "url", url: "http://127.0.0.1:9/m.json" } };
    expect(isSparkCatalogOff([asObject])).toBe(true);
    expect(isSparkCatalogOff([{ ...asObject, source: { source: "url", url: "https://example.com/m.json" } }])).toBe(false);
    expect(isSparkCatalogOff([{ ...asObject, source: { source: "github", repo: "a/b" } }])).toBe(false);
  });

  it("the shipped default official source is detected as off when the switch is off", () => {
    const official = DEFAULT_PLUGIN_MARKETPLACES.find(
      (m) => m.id === SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    )!;
    expect(isSparkCatalogOff([official])).toBe(process.env.SPARK_ALLOW_VENDOR_ENDPOINTS !== "1");
  });

  it("refresh-all never calls the off catalog and shows no 'fetch failed'", async () => {
    const store = createPluginManagementStore();
    const calls: Array<string | undefined> = [];
    const markets = [
      { id: inert.id, source: { source: "url", url: inert.source }, name: "o", pluginCount: 0, isOfficial: true },
      { id: "mine", name: "mine", source: "https://example.com/m.json", pluginCount: 0, isOfficial: false },
    ];
    const service = {
      listPlugins: async () => ({ plugins: [], diagnostics: [] }),
      getPluginsOverview: async () => ({
        marketplaces: markets,
        availablePlugins: [],
        installedPlugins: [],
        restorableBuiltins: [],
        diagnostics: [],
      }),
      updatePluginMarketplace: vi.fn(async (p: { marketplace?: string }) => {
        calls.push(p.marketplace);
        if (!p.marketplace || p.marketplace === SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID) {
          throw new Error("fetch failed");
        }
        return { diagnostics: [] };
      }),
    } as never;
    store.setState({
      workspacePath: "/w",
      marketplaces: [
        { id: inert.id, source: { source: "url", url: inert.source }, name: "o", pluginCount: 0, isOfficial: true },
        { id: "mine", name: "mine", source: { source: "url", url: "https://example.com/m.json" }, pluginCount: 0, isOfficial: false },
      ],
    } as never);
    store.setState({ updateMarketplace: store.getState().updateMarketplace });
    await store.getState().updateMarketplace(null, service);
    expect(calls).not.toContain(undefined);
    expect(calls).not.toContain(SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID);
    expect(calls).toEqual(["mine"]);
    expect(store.getState().error).toBeNull();
  });

  it("page skips auto refresh and has a plain message (source-text check, weak)", () => {
    const page = readFileSync(resolve(__dirname, "../src/settings/PluginStorePage.tsx"), "utf8");
    expect(page).toContain("!isSparkCatalogOff(marketplaces)");
    expect(page).toContain("pluginStore.catalogOff");
  });

  it("saved refresh failure of the off catalog is not shown in the Sources dialog", () => {
    const off = { id: SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID, source: { source: "url", url: "http://127.0.0.1:9/m.json" } };
    expect(shouldShowMarketplaceRefreshFailure(off)).toBe(false);
    expect(shouldShowMarketplaceRefreshFailure({ ...off, source: { source: "url", url: "https://example.com/m.json" } })).toBe(true);
    expect(shouldShowMarketplaceRefreshFailure({ id: "claude-plugins-official", source: {} })).toBe(false);
    expect(shouldShowMarketplaceRefreshFailure({ id: "mine", source: { source: "github", repo: "a/b" } })).toBe(true);
    const dlg = readFileSync(resolve(__dirname, "../src/settings/PluginStoreSourcesDialog.tsx"), "utf8");
    expect(dlg).toContain("shouldShowMarketplaceRefreshFailure(marketplace)");
  });

  it("Spark's own catalog shows as 'Spark plugins', not the internal id", () => {
    expect(resolveMarketplaceDisplayName(SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID, [], "Claude Code plugins")).toBe("Spark plugins");
    expect(resolveMarketplaceDisplayName("my-own", [], "Claude Code plugins")).toBe("my-own");
  });
});
