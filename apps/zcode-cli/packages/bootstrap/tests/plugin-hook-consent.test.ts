/* #41a（R548，DECISIONS #41）：插件 hook 同意存储。
   同意绑定 (pluginId, hookDigest)；撤销删除该插件全部记录；存储损坏时读端 fail closed、
   写端拒绝覆盖，保留原文件供排查。 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  listPluginHookConsents,
  setPluginHookConsent,
} from "../src/plugin-hook-consent/index.js";

let root: string;
let userConfigPath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "spark-plugin-hook-consent-"));
  // 通过用户配置把存储根指到临时目录，避免触碰真实用户目录。
  userConfigPath = join(root, "config.json");
  await writeFile(userConfigPath, JSON.stringify({ storage: { dir: root } }), "utf8");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("plugin hook consent store", () => {
  it("空存储读出空同意表", async () => {
    expect(await listPluginHookConsents({ userConfigPath })).toEqual({});
  });

  it("同意后按 pluginId 记录声明摘要；撤销后清空", async () => {
    expect(
      await setPluginHookConsent({
        pluginId: "demo",
        hookDigest: "digest-v1",
        consented: true,
        userConfigPath,
      }),
    ).toEqual({ accepted: true });
    expect(await listPluginHookConsents({ userConfigPath })).toEqual({ demo: "digest-v1" });

    expect(
      await setPluginHookConsent({ pluginId: "demo", consented: false, userConfigPath }),
    ).toEqual({ accepted: true });
    expect(await listPluginHookConsents({ userConfigPath })).toEqual({});
  });

  it("重复同意只保留最新摘要（声明变化后重新确认）", async () => {
    await setPluginHookConsent({
      pluginId: "demo",
      hookDigest: "digest-v1",
      consented: true,
      userConfigPath,
    });
    await setPluginHookConsent({
      pluginId: "demo",
      hookDigest: "digest-v2",
      consented: true,
      userConfigPath,
    });
    expect(await listPluginHookConsents({ userConfigPath })).toEqual({ demo: "digest-v2" });
  });

  it("没有声明摘要的同意被拒绝", async () => {
    expect(
      await setPluginHookConsent({ pluginId: "demo", consented: true, userConfigPath }),
    ).toEqual({ accepted: false });
    expect(await listPluginHookConsents({ userConfigPath })).toEqual({});
  });

  it("存储损坏：读端 fail closed 返回 undefined，写端拒绝覆盖并保留原文件", async () => {
    await setPluginHookConsent({
      pluginId: "demo",
      hookDigest: "digest-v1",
      consented: true,
      userConfigPath,
    });
    const storePath = join(root, "security", "plugin-hook-consent-v1.json");
    const original = await readFile(storePath, "utf8");
    await writeFile(storePath, "{ not json", "utf8");

    expect(await listPluginHookConsents({ userConfigPath })).toBeUndefined();
    expect(
      await setPluginHookConsent({
        pluginId: "demo",
        hookDigest: "digest-v2",
        consented: true,
        userConfigPath,
      }),
    ).toEqual({ accepted: false });
    // 损坏文件没有被覆盖成只剩新记录。
    expect(await readFile(storePath, "utf8")).not.toBe(original);
    expect(await readFile(storePath, "utf8")).toBe("{ not json");
  });
});
