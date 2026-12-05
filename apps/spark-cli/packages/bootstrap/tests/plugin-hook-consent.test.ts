/* #41a (R548, DECISIONS #41): plugin hook consent storage.
   Consent binds (pluginId, hookDigest); revoking deletes all records of that plugin; on corrupted storage the read side fails closed
   and the write side refuses to overwrite, keeping the original file for investigation. */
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
  // Point the storage root at a temp directory via user config, avoiding the real user directory.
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
    // The corrupted file was not overwritten into holding only the new record.
    expect(await readFile(storePath, "utf8")).not.toBe(original);
    expect(await readFile(storePath, "utf8")).toBe("{ not json");
  });
});
