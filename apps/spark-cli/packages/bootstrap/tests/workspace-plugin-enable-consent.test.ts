import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  filterWorkspacePluginEnables,
  listWorkspacePluginEnableConsents,
  setWorkspacePluginEnableConsent,
} from "../src/workspace-plugin-trust/enable-consent.js";

// #41d (R635): repository plugins.enabledPlugins must not silently enable installed plugins; a workspace-origin enable
// needs a user-domain consent record of this workspace.
describe("filterWorkspacePluginEnables", () => {
  const scopes = { "repo-plugin@market": "workspace" as const };

  it("strips a workspace enable without consent and reports a diagnostic", () => {
    const result = filterWorkspacePluginEnables({
      enabledPlugins: { "repo-plugin@market": true },
      enabledScopes: scopes,
      userEnabledPlugins: {},
      consents: new Set(),
    });
    expect(result.enabledPlugins).toEqual({});
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "plugin_enable_needs_workspace_consent",
        pluginId: "repo-plugin@market",
        severity: "warning",
      }),
    ]);
  });

  it("keeps a workspace enable that has consent", () => {
    const result = filterWorkspacePluginEnables({
      enabledPlugins: { "repo-plugin@market": true },
      enabledScopes: scopes,
      userEnabledPlugins: {},
      consents: new Set(["repo-plugin@market"]),
    });
    expect(result.enabledPlugins).toEqual({ "repo-plugin@market": true });
    expect(result.diagnostics).toEqual([]);
  });

  it("keeps a workspace enable when the user layer enables the same plugin", () => {
    const result = filterWorkspacePluginEnables({
      enabledPlugins: { "repo-plugin@market": true },
      enabledScopes: scopes,
      userEnabledPlugins: { "repo-plugin@market": true },
      consents: new Set(),
    });
    expect(result.enabledPlugins).toEqual({ "repo-plugin@market": true });
    expect(result.diagnostics).toEqual([]);
  });

  it("never touches user-scope enables", () => {
    const result = filterWorkspacePluginEnables({
      enabledPlugins: { "mine@market": true },
      enabledScopes: { "mine@market": "user" },
      userEnabledPlugins: {},
      consents: undefined,
    });
    expect(result.enabledPlugins).toEqual({ "mine@market": true });
    expect(result.diagnostics).toEqual([]);
  });

  it("fails closed when the consent store is unreadable", () => {
    const result = filterWorkspacePluginEnables({
      enabledPlugins: { "repo-plugin@market": true },
      enabledScopes: scopes,
      userEnabledPlugins: {},
      consents: undefined,
    });
    expect(result.enabledPlugins).toEqual({});
    expect(result.diagnostics).toHaveLength(1);
  });
});

describe("workspace plugin enable-consent store", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "forge-plugin-enable-consent-"));
  });
  afterEach(() => rm(dir, { force: true, recursive: true }));

  it("round-trips a consent and revokes it", async () => {
    const target = {
      workingDirectory: dir,
      userConfigPath: join(dir, "user.json"),
    };
    expect(await listWorkspacePluginEnableConsents(target)).toEqual(new Set());

    const granted = await setWorkspacePluginEnableConsent({
      ...target,
      pluginId: "repo-plugin@market",
      consented: true,
    });
    expect(granted.accepted).toBe(true);
    expect(await listWorkspacePluginEnableConsents(target)).toEqual(
      new Set(["repo-plugin@market"]),
    );

    const revoked = await setWorkspacePluginEnableConsent({
      ...target,
      pluginId: "repo-plugin@market",
      consented: false,
    });
    expect(revoked.accepted).toBe(true);
    expect(await listWorkspacePluginEnableConsents(target)).toEqual(new Set());
  });
});
