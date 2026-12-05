/* #41a（R548，DECISIONS #41）：第三方插件 hook 准入矩阵与声明摘要稳定性。
   同意按 (pluginId, hookDigest) 判定；官方 marketplace 与无 hook 插件不受影响；
   SPARK_PLUGIN_HOOKS_ALLOW 仍是手动放行通道。 */
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  canRunPluginHooks,
  computePluginHookDigest,
} from "../src/plugins/index.js";
import type { LoadedPlugin } from "../src/plugins/index.js";

const THIRD_PARTY = "some-third-party-marketplace";
const OFFICIAL = "zcode-plugins-official";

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
