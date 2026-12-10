import { describe, expect, it } from "vitest";
import {
  isDiscoverableOfficialPlugin,
  isPluginStoreVisible,
  RETIRED_STORE_PLUGIN_IDS,
} from "../src/plugin-store-visibility.js";

describe("plugin store visibility retired rules", () => {
  it("hides the retired sites plugin from the store", () => {
    expect(isPluginStoreVisible("forge-site@spark-plugins-official")).toBe(false);
  });
  it("keeps the earlier retired restore-legacy-sessions entry hidden", () => {
    expect(isPluginStoreVisible("restore-legacy-sessions@spark-plugins-official")).toBe(false);
  });
  it("blocks the retired sites plugin from agent discovery", () => {
    expect(isDiscoverableOfficialPlugin("forge-site@spark-plugins-official")).toBe(false);
  });
  it("keeps shipping official plugins visible and discoverable", () => {
    for (const id of [
      "pdf@spark-plugins-official",
      "documents@spark-plugins-official",
      "browser-use@spark-plugins-official",
    ]) {
      expect(isPluginStoreVisible(id)).toBe(true);
      expect(isDiscoverableOfficialPlugin(id)).toBe(true);
    }
  });
  it("names the retired ids explicitly", () => {
    expect([...RETIRED_STORE_PLUGIN_IDS].sort()).toEqual([
      "restore-legacy-sessions@spark-plugins-official",
      "forge-site@spark-plugins-official",
    ]);
  });
});
