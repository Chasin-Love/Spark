// plugins/referenceCatalog protocol-contract regression (docs/plugin-reference-mention.md section 5):
// session authority (frozen catalog reading the App of the session record directly), workspace authority
// (the resolveSparkPlugins live projection), and fail closed when the session does not exist (no falling back to workspace).
// The mechanism evidence of catalog construction and conflict semantics is in core (plugin-reference.test.ts).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

// Same cause as plugins-protocol.test.ts: the protocol handler user config resolution must be isolated from the real HOME.
// The fix cause: a vi.mock factory is hoisted to the module top; if the temp directory were created at module scope and referenced,
// any import-time homedir() call in the dependency chain would hit TDZ; here the directory creation goes inside the factory.
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const { mkdtempSync } = await import("node:fs");
  const { join: joinPath } = await import("node:path");
  const fakeHome = mkdtempSync(joinPath(actual.tmpdir(), "forge-plugin-reference-home-"));
  (globalThis as { __pluginReferenceFakeHome?: string }).__pluginReferenceFakeHome = fakeHome;
  return { ...actual, homedir: () => fakeHome };
});

import {
  forgeProtocolMethods,
  sparkPluginsReferenceCatalogParamsSchema,
  sparkPluginsReferenceCatalogResultSchema,
} from "@spark/shared";
import type { PluginReferenceCatalog } from "@spark/contracts";
import { getPluginReferenceCatalog } from "../src/forge-protocol/plugin-reference-catalog.js";
import type {
  ForgeProtocolAgentServerContext,
  ForgeProtocolSessionRecord,
} from "../src/forge-protocol/server-types.js";

afterAll(async () => {
  const fakeHome = (globalThis as { __pluginReferenceFakeHome?: string }).__pluginReferenceFakeHome;
  if (fakeHome) {
    await rm(fakeHome, { force: true, recursive: true });
  }
});

const SESSION_CATALOG: PluginReferenceCatalog = {
  plugins: [
    {
      pluginId: "frozen@mkt-a",
      name: "frozen",
      marketplace: "mkt-a",
      enabled: true,
      conflictingPluginIds: [],
      skillQualifiedNames: ["frozen:probe"],
      mcpServerNames: ["plugin:frozen:main"],
      subagentNames: ["frozen:reviewer"],
      rootPath: "/plugins/frozen",
    },
  ],
};

function contextWithSession(sessionId: string): ForgeProtocolAgentServerContext {
  const record = {
    app: {
      getPluginReferenceCatalog: () => SESSION_CATALOG,
    },
  } as unknown as ForgeProtocolSessionRecord;
  return {
    sessions: new Map([[sessionId, record]]),
  } as unknown as ForgeProtocolAgentServerContext;
}

describe("plugins/referenceCatalog protocol", () => {
  it("registers the protocol method and schemas", () => {
    expect(forgeProtocolMethods.pluginsReferenceCatalog).toBe("plugins/referenceCatalog");
    expect(() =>
      sparkPluginsReferenceCatalogParamsSchema.parse({
        workspace: { workspacePath: "/w", workspaceKey: "/w" },
        sessionId: "sess_x",
      }),
    ).not.toThrow();
    expect(() =>
      sparkPluginsReferenceCatalogResultSchema.parse({
        authority: "workspace",
        plugins: [
          {
            pluginId: "demo@mkt",
            name: "demo",
            marketplace: "mkt",
            icon: "https://cdn.example.com/demo.png",
            // The display-only localized display-name projection (following the icon precedent): for Picker display/search only.
            displayName: "Demo Plugin",
            displayNameI18n: { "zh-CN": "演示插件" },
            description: "Demo description",
            descriptionI18n: { "zh-CN": "演示描述" },
            enabled: true,
            conflictingPluginIds: [],
            skillQualifiedNames: [],
            mcpServerNames: [],
            subagentNames: [],
          },
        ],
      }),
    ).not.toThrow();
  });

  it("serves the session-owned frozen catalog when sessionId resolves (identifiers-only)", async () => {
    const result = await getPluginReferenceCatalog(contextWithSession("sess_a"), {
      workspace: { workspacePath: "/w", workspaceKey: "/w" },
      sessionId: "sess_a",
    });
    expect(result.authority).toBe("session");
    const enriched = await getPluginReferenceCatalog(
      contextWithSession("sess_a"),
      {
        workspace: { workspacePath: "/w", workspaceKey: "/w" },
        sessionId: "sess_a",
      },
      true,
    );
    expect(enriched.plugins.map((x) => x.pluginId)).toEqual(["frozen@mkt-a"]);
    expect(enriched.plugins[0]?.category).toBe("other");
    expect(result.plugins).toEqual([
      {
        pluginId: "frozen@mkt-a",
        name: "frozen",
        marketplace: "mkt-a",
        enabled: true,
        conflictingPluginIds: [],
        skillQualifiedNames: ["frozen:probe"],
        mcpServerNames: ["plugin:frozen:main"],
        subagentNames: ["frozen:reviewer"],
      },
    ]);
    expect(() => sparkPluginsReferenceCatalogResultSchema.parse(result)).not.toThrow();
  });

  it("fails closed when the sessionId is unknown instead of falling back to workspace authority", async () => {
    await expect(
      getPluginReferenceCatalog(contextWithSession("sess_a"), {
        workspace: { workspacePath: "/w", workspaceKey: "/w" },
        sessionId: "sess_missing",
      }),
    ).rejects.toThrow(/Session is not active/);
  });

  it("serves the live workspace catalog when no sessionId is provided (draft picker)", async () => {
    const root = await mkdtemp(join(tmpdir(), "forge-plugin-reference-workspace-"));
    const previousStorageDir = process.env.SPARK_STORAGE_DIR;
    process.env.SPARK_STORAGE_DIR = join(root, "cli");
    try {
      const result = await getPluginReferenceCatalog({} as ForgeProtocolAgentServerContext, {
        workspace: { workspacePath: root, workspaceKey: root },
      });
      expect(result.authority).toBe("workspace");
      expect(() => sparkPluginsReferenceCatalogResultSchema.parse(result)).not.toThrow();
      // The workspace catalog comes from current discovery results: entries need a stable `name@marketplace` id and carry no rootPath.
      for (const entry of result.plugins) {
        expect(entry.pluginId).toBe(`${entry.name}@${entry.marketplace}`);
      }
      const forgeGuide = result.plugins.find(
        (entry) => entry.pluginId === "forge-guide@spark-plugins-official",
      );
      // Vendor master switch: with SPARK_ALLOW_VENDOR_ENDPOINTS unset the icon URL is the inert address.
      expect(forgeGuide?.icon).toBe(
        process.env.SPARK_ALLOW_VENDOR_ENDPOINTS === "1"
          ? "https://cdn-forge.z.ai/forge/official-plugin/assets/forge-guide/icon.png"
          : "http://127.0.0.1:9/forge/official-plugin/assets/forge-guide/icon.png",
      );
      // The builtin seed listing localized display name enters the catalog through the display-only channel,
      // for Picker Chinese search/display (Chinese search of plugin @ references).
      expect(forgeGuide?.category).toBeUndefined();
      const enriched = await getPluginReferenceCatalog(
        {} as ForgeProtocolAgentServerContext,
        {
          workspace: { workspacePath: root, workspaceKey: root },
        },
        true,
      );
      expect(enriched.plugins.find((x) => x.pluginId === forgeGuide?.pluginId)?.category).toBe(
        "utilities",
      );
      expect(enriched.plugins.map((x) => x.pluginId)).toEqual(
        result.plugins.map((x) => x.pluginId),
      );
      expect(() => sparkPluginsReferenceCatalogResultSchema.parse(enriched)).not.toThrow();
      expect(forgeGuide?.displayName).toBe("Spark Guide");
      expect(forgeGuide?.displayNameI18n?.["zh-CN"]).toBe("Spark Guide");
      expect(forgeGuide?.description).toEqual(expect.any(String));
      expect(forgeGuide?.descriptionI18n?.["zh-CN"]).toEqual(expect.any(String));
      expect(
        enriched.plugins.find((x) => x.pluginId === forgeGuide?.pluginId)?.descriptionI18n,
      ).toEqual(forgeGuide?.descriptionI18n);
    } finally {
      if (previousStorageDir === undefined) delete process.env.SPARK_STORAGE_DIR;
      else process.env.SPARK_STORAGE_DIR = previousStorageDir;
      await rm(root, { force: true, recursive: true });
    }
  });
});
