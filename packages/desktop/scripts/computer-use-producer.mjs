import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * Determine whether the currently installed `@spark/cua` is the closed-source real producer or the open-source placeholder package.
 *
 * Closed-source builds use the real producer in `packages/spark-cua` inside the workspace; the open-source export replaces that directory wholesale with a placeholder package,
 * which declares `sparkCuaPlaceholder: true` in package.json (pre-rename manifests: `zcodeCuaPlaceholder`), and all capabilities fail closed.
 * In development, build and packaging, the steps that serve only the real Computer Use (building the Helper, staging plugin native dependencies,
 * Windows Helper resources, verifying the packaged Helper) are all gated by this check, and skip when no real producer is detected,
 * so a missing private artifact cannot make the entry points of the open-source tree fail. For the spec see docs/desktop/computer-use-producer-detection.md.
 *
 * Build configs (electron-builder, tsup) evaluate synchronously, and here only one small synchronous file read is done.
 */
export function readComputerUseProducer({ desktopPackageRoot }) {
  // Look upward from the desktop package for the nearest install: the closed-source hoisted layout is at the repo root, and the open-source placeholder package is linked under the desktop package.
  for (let dir = resolve(desktopPackageRoot); ; dir = dirname(dir)) {
    // The open-source placeholder installs as @spark/cua; the closed-source producer may still
    // hoist under its pre-rename name. Probe the current name first, then the legacy one.
    const manifestPath = [
      resolve(dir, "node_modules", "@spark", "cua", "package.json"),
      resolve(dir, "node_modules", "@zcode", "zcode-cua", "package.json"),
    ].find((candidate) => existsSync(candidate));
    if (manifestPath) {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      return {
        installed: true,
        // LEGACY COMPAT: pre-rename placeholder manifests carry `zcodeCuaPlaceholder`.
        placeholder: (manifest.sparkCuaPlaceholder ?? manifest.zcodeCuaPlaceholder) === true,
        manifest,
        packageRoot: dirname(manifestPath),
      };
    }
    if (dirname(dir) === dir) return { installed: false, placeholder: false };
  }
}

export function isRealComputerUseProducerInstalled({ desktopPackageRoot }) {
  const producer = readComputerUseProducer({ desktopPackageRoot });
  return producer.installed && !producer.placeholder;
}
