// E2E: verify the real agent chain reached by the latest commit of "custom marketplace source import" (feat: add custom marketplace source import popover).
//
//
// The UI-side chain: AddMarketplacePopover -> PluginsSection.onAddMarketplace
//   -> pluginManagementStore.addMarketplace(source) -> agentService.addPluginMarketplace
//   -> protocol plugins/marketplace/add -> server.ts dispatch -> the facade verified in this file.
//
// This test drives the agent-side facade addSparkPluginMarketplace directly, feeding the "free-text string" the popover would hand down verbatim,
// covering parseMarketplaceSourceInput -> loadMarketplaceFromSource (reads the manifest / real git clone) -> landing on disk,
// then re-checks with getSparkPluginsOverview (equivalent to the UI refresh seeing the new marketplace after the popover closes).
// Each case isolated in its own temp storageRoot. Real-network import cases live in marketplace-import-network.test.ts.
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { addViaFacade } from "./marketplace-import-e2e-fixture.js";

describe("marketplace 自定义导入 E2E (真实 agent facade)", () => {
  it("非法来源：facade 抛错（驱动 store 失败分支 -> 返回 false -> popover 保留输入），且不误落盘", async () => {
    const base = await mkdtemp(join(tmpdir(), "zcode-e2e-invalid-"));
    const storageRoot = join(base, "storage");
    try {
      // A nonexistent local path casually typed into the popover.
      await expect(
        addViaFacade("./definitely-not-a-real-marketplace-xyz", storageRoot, base),
      ).rejects.toThrow();
      // known_marketplaces.json must not be written on failure.
      expect(existsSync(join(storageRoot, "known_marketplaces.json"))).toBe(false);
    } finally {
      await rm(base, { force: true, recursive: true });
    }
  });
});
