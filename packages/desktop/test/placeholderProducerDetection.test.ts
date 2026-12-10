import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  isRealComputerUseProducerInstalled,
  readComputerUseProducer,
} from "../scripts/computer-use-producer.mjs";
import { stageDevCuaPluginRuntime } from "../../../scripts/stage-dev-cua-plugin-runtime.mjs";

const roots: string[] = [];

function createWorkspace(
  cuaManifest: Record<string, unknown> | null,
  layout: "current" | "legacy" = "current",
) {
  const root = mkdtempSync(join(tmpdir(), "forge-cua-producer-"));
  roots.push(root);
  const desktopRoot = join(root, "packages", "desktop");
  mkdirSync(desktopRoot, { recursive: true });
  if (cuaManifest) {
    const cuaDir =
      layout === "current"
        ? join(root, "node_modules", "@spark", "cua")
        : join(root, "node_modules", "@forge", "forge-cua");
    mkdirSync(cuaDir, { recursive: true });
    writeFileSync(join(cuaDir, "package.json"), JSON.stringify(cuaManifest));
  }
  return desktopRoot;
}

afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
});

describe("Computer Use producer detection", () => {
  it("真实 producer：已安装且未声明占位", () => {
    const desktopRoot = createWorkspace({ name: "@spark/cua", version: "0.6.4" });
    expect(readComputerUseProducer({ desktopPackageRoot: desktopRoot })).toMatchObject({
      installed: true,
      placeholder: false,
    });
    expect(isRealComputerUseProducerInstalled({ desktopPackageRoot: desktopRoot })).toBe(true);
  });

  it("legacy layout: pre-rename producer package is still detected", () => {
    const desktopRoot = createWorkspace({ name: "@forge/forge-cua", version: "0.6.4" }, "legacy");
    expect(readComputerUseProducer({ desktopPackageRoot: desktopRoot })).toMatchObject({
      installed: true,
      placeholder: false,
    });
    expect(isRealComputerUseProducerInstalled({ desktopPackageRoot: desktopRoot })).toBe(true);
  });

  it("open-source placeholder: sparkCuaPlaceholder does not count as a real producer", () => {
    const desktopRoot = createWorkspace({ name: "@spark/cua", sparkCuaPlaceholder: true });
    expect(readComputerUseProducer({ desktopPackageRoot: desktopRoot })).toMatchObject({
      installed: true,
      placeholder: true,
    });
    expect(isRealComputerUseProducerInstalled({ desktopPackageRoot: desktopRoot })).toBe(false);
  });

  it("legacy flag: forgeCuaPlaceholder manifests still count as placeholder", () => {
    const desktopRoot = createWorkspace({ name: "@spark/cua", forgeCuaPlaceholder: true });
    expect(readComputerUseProducer({ desktopPackageRoot: desktopRoot })).toMatchObject({
      installed: true,
      placeholder: true,
    });
    expect(isRealComputerUseProducerInstalled({ desktopPackageRoot: desktopRoot })).toBe(false);
  });

  it("未安装任何 producer 时不算真实 producer", () => {
    const desktopRoot = createWorkspace(null);
    expect(readComputerUseProducer({ desktopPackageRoot: desktopRoot }).installed).toBe(false);
    expect(isRealComputerUseProducerInstalled({ desktopPackageRoot: desktopRoot })).toBe(false);
  });

  it("占位包下 dev 插件运行时暂存直接跳过，不要求 sharp 与插件清单", () => {
    const desktopRoot = createWorkspace({ name: "@spark/cua", forgeCuaPlaceholder: true });
    expect(
      stageDevCuaPluginRuntime({
        env: { SPARK_CUA_DEV_MODE: "1" },
        desktopPackageRoot: desktopRoot,
        pluginRoot: join(desktopRoot, "missing-plugin"),
      }),
    ).toEqual([]);
  });
});
