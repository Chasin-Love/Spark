import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  desktopProductIdentities,
  resolveDesktopArtifactSuffix,
  resolveDesktopProductFlavor,
  resolveWindowsAppUserModelId,
  resolveWindowsAppUserModelIdForFlavor,
  resolveDesktopProductIdentity,
} from "../scripts/desktop-product-identity.mjs";

describe("desktop product identity", () => {
  it("根锁文件的发布版本与构建版本一致", () => {
    // Merging the upstream release commit only aligns the current version, and does not restore the old upstream version or recompute the dependency lock.
    const readRootJson = (name: string) =>
      JSON.parse(readFileSync(resolve(import.meta.dirname, "../../..", name), "utf8"));
    const version = readRootJson("package.json").version;
    const lock = readRootJson("package-lock.json");
    expect(lock.version).toBe(version);
    expect(lock.packages[""].version).toBe(version);
  });

  it("SPARK_ENV=test 使用可与生产版并排安装的 Preview 身份", () => {
    expect(resolveDesktopProductIdentity({ SPARK_ENV: "test" })).toEqual({
      flavor: "preview",
      appId: "dev.spark.app.preview",
      productName: "Spark Preview",
      linuxExecutableName: "spark-preview",
      linuxPackageName: "spark-preview",
      cuaHelperInstallVariant: "preview",
    });
  });

  it("SPARK_PREVIEW_IDENTITY=1 让生产后端的构建改用 Preview 身份", () => {
    // Identity and backend environment are on separate axes: the same Preview identity can connect to either the test backend or the production backend.
    for (const flag of ["1", " 1 "]) {
      const env = { SPARK_ENV: "production", SPARK_PREVIEW_IDENTITY: flag };
      expect(resolveDesktopProductFlavor(env)).toBe("preview");
      expect(resolveDesktopProductIdentity(env)).toBe(desktopProductIdentities.preview);
    }
    for (const flag of ["", "0"]) {
      const env = { SPARK_ENV: "production", SPARK_PREVIEW_IDENTITY: flag };
      expect(resolveDesktopProductFlavor(env)).toBe("production");
    }
  });

  it("开关只认 1/0：其它拼写在构建期直接失败，不能在路由层漏匹配却在脚本层开启", () => {
    // The CI workflow rules and the release gate do an exact == "1" comparison; if the script layer also accepted true/yes/on,
    // `SPARK_PREVIEW_IDENTITY=true` would land in the @electron/dev production acceptance directory while producing a Preview identity package.
    for (const flag of ["true", "yes", "on", "false", "no", "off", "2"]) {
      expect(() =>
        resolveDesktopProductFlavor({ SPARK_ENV: "production", SPARK_PREVIEW_IDENTITY: flag }),
      ).toThrow(/expected 1 or 0/);
    }
  });

  it("测试后端永远是 Preview 身份，开关无法把它变成正式 ZCode", () => {
    expect(resolveDesktopProductFlavor({ SPARK_ENV: "test", SPARK_PREVIEW_IDENTITY: "0" })).toBe(
      "preview",
    );
    expect(resolveDesktopProductFlavor({ SPARK_ENV: "test", SPARK_PREVIEW_IDENTITY: "1" })).toBe(
      "preview",
    );
  });

  it("产物后缀只标记后端环境，生产后端的 Preview 包靠 productName 区分", () => {
    expect(resolveDesktopArtifactSuffix({ SPARK_ENV: "test" })).toBe("_TEST");
    expect(resolveDesktopArtifactSuffix({ SPARK_ENV: "production" })).toBe("");
    expect(
      resolveDesktopArtifactSuffix({ SPARK_ENV: "production", SPARK_PREVIEW_IDENTITY: "1" }),
    ).toBe("");
    expect(resolveDesktopArtifactSuffix({})).toBe("_TEST");
  });

  it("SPARK_ENV=production 完整保留正式包身份", () => {
    expect(resolveDesktopProductIdentity({ SPARK_ENV: "production" })).toBe(
      desktopProductIdentities.production,
    );
    expect(desktopProductIdentities.production).toEqual({
      flavor: "production",
      appId: "dev.spark.app",
      productName: "Spark",
      linuxExecutableName: "spark",
      linuxPackageName: "spark",
      cuaHelperInstallVariant: null,
    });
  });

  it("未注入或未知环境时不应误生成正式安装身份", () => {
    expect(resolveDesktopProductIdentity({}).flavor).toBe("preview");
    expect(resolveDesktopProductIdentity({ SPARK_ENV: "staging" }).flavor).toBe("preview");
  });

  it("打包态 Windows AUMID 必须和 NSIS appId 保持一致", () => {
    expect(resolveWindowsAppUserModelId({ SPARK_ENV: "production" })).toBe(
      desktopProductIdentities.production.appId,
    );
    expect(resolveWindowsAppUserModelId({ SPARK_ENV: "test" })).toBe(
      desktopProductIdentities.preview.appId,
    );
    expect(
      resolveWindowsAppUserModelId({ SPARK_ENV: "production", SPARK_PREVIEW_IDENTITY: "1" }),
    ).toBe(desktopProductIdentities.preview.appId);
    // The main process takes the AUMID by the compile-time flavor, and does not depend on environment variables on the machine after installation.
    expect(resolveWindowsAppUserModelIdForFlavor("preview")).toBe(
      desktopProductIdentities.preview.appId,
    );
    expect(resolveWindowsAppUserModelIdForFlavor("production")).toBe(
      desktopProductIdentities.production.appId,
    );
  });

  it("开发态继续使用独立 AUMID，避免污染打包版 Shell 身份", () => {
    expect(resolveWindowsAppUserModelId({}, { isPackaged: false })).toBe("dev.spark.app.development.n7");
  });
});
