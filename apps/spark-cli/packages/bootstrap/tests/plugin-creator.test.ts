import { describe, expect, it } from "vitest";
import { access, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  OFFICIAL_NODE_REPL_HOST_PLUGIN_NAME,
  OFFICIAL_PLUGIN_DEFINITIONS,
} from "../src/app/official-plugin-definitions.js";

// A seed unit not user-facing and not entering the marketplace: it carries only shared runtime products, hence no listing.
// Entries outside the whitelist must all carry a Chinese description; a missing listing still goes red.
const SEED_ONLY_PLUGIN_NAMES = new Set<string>([OFFICIAL_NODE_REPL_HOST_PLUGIN_NAME]);

describe("bundled Plugin Creator", () => {
  it("ships a default-enabled creator with every referenced resource and localized description", async () => {
    const definition = OFFICIAL_PLUGIN_DEFINITIONS.find((item) => item.name === "plugin-creator");
    expect(definition).toMatchObject({
      defaultEnabled: true,
      version: "0.1.1",
      listing: { displayName_i18n: { "zh-CN": "Plugin Creator" } },
    });
    const root = fileURLToPath(new URL("../../plugin-creator-plugin/", import.meta.url));
    const manifest = JSON.parse(await readFile(join(root, ".zcode-plugin/plugin.json"), "utf8"));
    expect(manifest.version).toBe(definition?.version);
    for (const path of definition?.requiredSeedPaths ?? []) await access(join(root, path));
    const skill = await readFile(join(root, "skills/plugin-creator/SKILL.md"), "utf8");
    expect(skill).toContain("name: plugin-creator");
    expect(skill).toContain("zcode plugins validate");
  });
  // English-only rebrand: zh-CN entries now carry English text.
  it("provides localized descriptions for all bundled entries", () => {
    for (const definition of OFFICIAL_PLUGIN_DEFINITIONS) {
      if (SEED_ONLY_PLUGIN_NAMES.has(definition.name)) {
        // Reverse-pin the seed unit design: it must always stay out of the marketplace; if someone gives it a listing,
        // the ownership has changed and whether it is user-facing should be decided first, instead of letting this case silently pass.
        expect(definition.listing, definition.name).toBeUndefined();
        continue;
      }
      expect(definition.listing?.description_i18n?.["zh-CN"], definition.name).toBeTruthy();
    }
  });
});
