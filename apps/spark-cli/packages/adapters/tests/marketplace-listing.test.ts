import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { describeMarketplacePlugin } from "../src/plugins/index.js";
import {
  loadMarketplaceManifestSync,
  normalizeAuthorValue,
  parseEntryExtensionSummary,
  parseEntryStoreListing,
} from "../src/plugins/marketplace.js";

// Parse tests for Store Listing info and the featured curation list:
// input shape aligned with the official CDN catalog schema (description_i18n / displayName_i18n / author objects etc.),
// see docs/plugin-marketplace-ui-ux.md, "Data model and schema extensions".
describe("marketplace store listing", () => {
  const cleanups: string[] = [];
  afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
  });

  async function makeStorageRoot(prefix: string): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), prefix));
    cleanups.push(dir);
    return dir;
  }

  it("parses listing fields and top-level featured from a CDN-shaped manifest", async () => {
    const storageRoot = await makeStorageRoot("zcode-marketplace-listing-");
    const marketplaceDir = join(storageRoot, "marketplaces", "zcode-plugins-official");
    await mkdir(marketplaceDir, { recursive: true });
    await writeFile(
      join(marketplaceDir, "marketplace.json"),
      JSON.stringify({
        name: "zcode-plugins-official",
        description: "Official ZCode plugins marketplace",
        featured: ["example-plugin", " ", 42, "another"],
        plugins: [
          {
            name: "example-plugin",
            description: "A minimal template plugin",
            description_i18n: { "zh-CN": "一个最小模板插件" },
            displayName: "Example Plugin",
            displayName_i18n: { "zh-CN": "示例插件" },
            version: "0.1.1",
            author: { name: "Z.ai", url: "https://z.ai" },
            category: "template",
            icon: "https://cdn-zcode.z.ai/icons/example.png",
            homepage: "https://z.ai/plugins/example",
            privacyPolicy: "https://z.ai/privacy",
            termsOfService: "https://z.ai/terms",
            heroImage: "https://cdn-zcode.z.ai/hero/example.png",
            examplePrompts: ["Try the example"],
            examplePrompts_i18n: { "zh-CN": ["试试这个示例"] },
            requiresPaidPlan: true,
            source: {
              source: "url",
              type: "zip",
              url: "https://cdn.example/x.zip",
              sha256: "a".repeat(64),
            },
          },
          {
            // An entry with no store fields at all: the listing must be absent, not an empty object.
            name: "bare-plugin",
            source: { source: "github", repo: "acme/bare-plugin" },
          },
          {
            // requiresPaidPlan honors only boolean true: ambiguous spellings count as no plan needed.
            name: "ambiguous-plan-plugin",
            requiresPaidPlan: "true",
            source: { source: "github", repo: "acme/ambiguous" },
          },
        ],
      }),
    );

    const manifest = loadMarketplaceManifestSync(storageRoot, "zcode-plugins-official");
    expect(manifest).not.toBeNull();
    // featured keeps only non-empty strings, preserving order.
    expect(manifest?.featured).toEqual(["example-plugin", "another"]);

    const example = manifest?.plugins.find((entry) => entry.name === "example-plugin");
    expect(example?.listing).toEqual({
      displayName: "Example Plugin",
      displayNameI18n: { "zh-CN": "示例插件" },
      descriptionI18n: { "zh-CN": "一个最小模板插件" },
      icon: "https://cdn-zcode.z.ai/icons/example.png",
      category: "template",
      author: "Z.ai",
      authorUrl: "https://z.ai",
      homepage: "https://z.ai/plugins/example",
      privacyPolicy: "https://z.ai/privacy",
      termsOfService: "https://z.ai/terms",
      heroImage: "https://cdn-zcode.z.ai/hero/example.png",
      examplePrompts: ["Try the example"],
      examplePromptsI18n: { "zh-CN": ["试试这个示例"] },
      requiresPaidPlan: true,
    });

    const bare = manifest?.plugins.find((entry) => entry.name === "bare-plugin");
    expect(bare?.listing).toBeUndefined();

    const ambiguous = manifest?.plugins.find((entry) => entry.name === "ambiguous-plan-plugin");
    expect(ambiguous?.listing).toBeUndefined();
  });

  it("normalizes author from string and object forms", () => {
    expect(normalizeAuthorValue("Acme")).toEqual({ name: "Acme" });
    expect(normalizeAuthorValue({ name: "Z.ai", url: "https://z.ai" })).toEqual({
      name: "Z.ai",
      url: "https://z.ai",
    });
    expect(normalizeAuthorValue("   ")).toBeUndefined();
    expect(normalizeAuthorValue(42)).toBeUndefined();
    expect(parseEntryStoreListing({ name: "x", author: "Acme" })).toEqual({ author: "Acme" });
  });

  it("preserves publisher classification independently of usage category", () => {
    expect(parseEntryStoreListing({ publisherType: "community", category: "productivity" }))
      .toEqual({ publisherType: "community", category: "productivity" });
    expect(parseEntryStoreListing({ publisherType: "official" }))
      .toEqual({ publisherType: "official" });
    expect(parseEntryStoreListing({ publisherType: "personal" })).toBeUndefined();
    expect(parseEntryStoreListing({ publisherType: true })).toBeUndefined();
  });

  // Region-targeted display per login area (docs/plugin-marketplace-ui-ux.md): only cn/global are kept and deduped;
  // unknown values are ignored without error, and absent, non-array, or empty-after-filter are not written, meaning visible in all regions.
  it("keeps only known store regions and omits the field when nothing is left", () => {
    expect(parseEntryStoreListing({ regions: ["cn"] })).toEqual({ regions: ["cn"] });
    expect(parseEntryStoreListing({ regions: ["global"] })).toEqual({ regions: ["global"] });
    expect(parseEntryStoreListing({ regions: ["global", "cn", "cn"] })).toEqual({
      regions: ["cn", "global"],
    });
    expect(parseEntryStoreListing({ regions: ["cn", "mars", 1, null] })).toEqual({
      regions: ["cn"],
    });
    expect(parseEntryStoreListing({ name: "x" })).toBeUndefined();
    expect(parseEntryStoreListing({ regions: [] })).toBeUndefined();
    expect(parseEntryStoreListing({ regions: ["mars"] })).toBeUndefined();
    expect(parseEntryStoreListing({ regions: "cn" })).toBeUndefined();
    expect(parseEntryStoreListing({ regions: { cn: true } })).toBeUndefined();
  });

  // Extension summary (docs/plugins/plugin-publishing.md section 4.2-4.3): the CLI only passes through, keeping only engines.zcode and string grants,
  // without checking scope format; it does not enter the Store Listing, and overview decides by request parameter whether to include it.
  it("parses the catalog extension summary and keeps only the two known keys", () => {
    expect(
      parseEntryExtensionSummary({
        extensionSummary: {
          engines: { zcode: "^1.4.0", node: ">=20" },
          grants: ["sessions.fullAccess", 42, "notifications"],
          main: "./dist/extension.js",
        },
      }),
    ).toEqual({ engines: { zcode: "^1.4.0" }, grants: ["sessions.fullAccess", "notifications"] });
    // Scope format is not checked: spellings the App does not know are judged incompatible by the App.
    expect(
      parseEntryExtensionSummary({ extensionSummary: { engines: { zcode: ">=1.4.0 <3" } } }),
    ).toEqual({ engines: { zcode: ">=1.4.0 <3" }, grants: [] });
    expect(parseEntryExtensionSummary({})).toBeUndefined();
    expect(parseEntryExtensionSummary({ extensionSummary: "^1.4.0" })).toBeUndefined();
    expect(parseEntryExtensionSummary({ extensionSummary: { grants: [] } })).toBeUndefined();
    expect(
      parseEntryExtensionSummary({ extensionSummary: { engines: { zcode: "  " } } }),
    ).toBeUndefined();
    expect(
      parseEntryExtensionSummary({ extensionSummary: { engines: { zcode: 1 } } }),
    ).toBeUndefined();
    expect(
      parseEntryStoreListing({
        extensionSummary: { engines: { zcode: "^1.4.0" }, grants: [] },
      }),
    ).toBeUndefined();
  });

  it("returns manifest display metadata from describeMarketplacePlugin for installed plugins", async () => {
    const storageRoot = await makeStorageRoot("zcode-describe-metadata-");
    const pluginRoot = join(storageRoot, "cache", "hello-market", "hello", "1.2.3");
    await mkdir(join(pluginRoot, ".zcode-plugin"), { recursive: true });
    await writeFile(
      join(pluginRoot, ".zcode-plugin", "plugin.json"),
      JSON.stringify({
        name: "hello",
        version: "1.2.3",
        description: "hello plugin",
        author: { name: "Acme", url: "https://acme.dev" },
        homepage: "https://acme.dev/hello",
      }),
    );
    await writeFile(
      join(storageRoot, "installed_plugins.json"),
      JSON.stringify({
        version: 1,
        plugins: [
          {
            id: "hello@hello-market",
            name: "hello",
            marketplace: "hello-market",
            version: "1.2.3",
            installPath: pluginRoot,
            installedAt: new Date(0).toISOString(),
            scope: "user",
          },
        ],
      }),
    );

    const result = await describeMarketplacePlugin({
      marketplace: "hello-market",
      name: "hello",
      storageRoot,
    });
    expect(result.metadata).toEqual({
      author: "Acme",
      authorUrl: "https://acme.dev",
      homepage: "https://acme.dev/hello",
      version: "1.2.3",
    });
  });
});
