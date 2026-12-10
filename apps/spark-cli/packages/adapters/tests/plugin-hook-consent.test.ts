/* #41a (R548, DECISIONS #41): admission matrix for third-party plugin hooks and declaration-summary stability.
   Consent is judged by (pluginId, hookDigest); the official marketplace and hookless plugins are unaffected;
   SPARK_PLUGIN_HOOKS_ALLOW is still the manual allow channel. */
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  canRunPluginHooks,
  computePluginHookDigest,
} from "../src/plugins/index.js";
import type { LoadedPlugin } from "../src/plugins/index.js";

const THIRD_PARTY = "some-third-party-marketplace";
const OFFICIAL = "spark-plugins-official";

function stubLoaded(marketplace: string, id = "demo-plugin"): LoadedPlugin {
  return { id, marketplace } as unknown as LoadedPlugin;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("computePluginHookDigest", () => {
  it("同一组 hook 声明摘要稳定", () => {
    const hooks = [{ event: "PreToolUse", command: "run-check.sh" }];
    expect(computePluginHookDigest(hooks)).toBe(computePluginHookDigest(hooks));
  });

  it("声明内容变化则摘要变化（旧同意失效）", () => {
    const before = computePluginHookDigest([{ command: "a.sh" }]);
    const after = computePluginHookDigest([{ command: "b.sh" }]);
    expect(before).not.toBe(after);
  });
});

describe("canRunPluginHooks", () => {
  it("插件没有 hook：直接放行", () => {
    expect(
      canRunPluginHooks({ loaded: stubLoaded(THIRD_PARTY), hookDigest: "x", hasHooks: false }),
    ).toBe(true);
  });

  it("官方 marketplace 的 hook 维持原样放行", () => {
    expect(
      canRunPluginHooks({ loaded: stubLoaded(OFFICIAL), hookDigest: "x", hasHooks: true }),
    ).toBe(true);
  });

  it("Workspace 信任的目录插件：一次信任放行 Hook（声明摘要变化会回到待信任）", () => {
    expect(
      canRunPluginHooks({
        loaded: stubLoaded(THIRD_PARTY),
        hookDigest: "digest-v1",
        hasHooks: true,
        workspaceTrusted: true,
      }),
    ).toBe(true);
  });

  it("Workspace 插件仅待信任（未信任）时：Hook 仍需要单独同意", () => {
    expect(
      canRunPluginHooks({
        loaded: stubLoaded(THIRD_PARTY),
        hookDigest: "digest-v1",
        hasHooks: true,
        workspaceTrusted: false,
      }),
    ).toBe(false);
  });

  it("第三方插件且同意摘要匹配当前声明：放行", () => {
    expect(
      canRunPluginHooks({
        loaded: stubLoaded(THIRD_PARTY),
        hookDigest: "digest-v1",
        hasHooks: true,
        consents: { "demo-plugin": "digest-v1" },
      }),
    ).toBe(true);
  });

  it("第三方插件且同意摘要过期（声明已变）：拒绝", () => {
    expect(
      canRunPluginHooks({
        loaded: stubLoaded(THIRD_PARTY),
        hookDigest: "digest-v2",
        hasHooks: true,
        consents: { "demo-plugin": "digest-v1" },
      }),
    ).toBe(false);
  });

  it("第三方插件且没有任何同意记录：拒绝", () => {
    expect(
      canRunPluginHooks({
        loaded: stubLoaded(THIRD_PARTY),
        hookDigest: "digest-v1",
        hasHooks: true,
        consents: {},
      }),
    ).toBe(false);
    expect(
      canRunPluginHooks({
        loaded: stubLoaded(THIRD_PARTY),
        hookDigest: "digest-v1",
        hasHooks: true,
      }),
    ).toBe(false);
  });

  it("SPARK_PLUGIN_HOOKS_ALLOW 仍可按 id 或 * 手动放行", () => {
    vi.stubEnv("SPARK_PLUGIN_HOOKS_ALLOW", "other-plugin, demo-plugin");
    expect(
      canRunPluginHooks({ loaded: stubLoaded(THIRD_PARTY), hookDigest: "x", hasHooks: true }),
    ).toBe(true);
    vi.stubEnv("SPARK_PLUGIN_HOOKS_ALLOW", "*");
    expect(
      canRunPluginHooks({ loaded: stubLoaded(THIRD_PARTY), hookDigest: "x", hasHooks: true }),
    ).toBe(true);
    vi.stubEnv("SPARK_PLUGIN_HOOKS_ALLOW", "other-plugin");
    expect(
      canRunPluginHooks({ loaded: stubLoaded(THIRD_PARTY), hookDigest: "x", hasHooks: true }),
    ).toBe(false);
  });
});
