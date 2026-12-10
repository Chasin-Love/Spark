import { keyringPlatformPackage } from "../../../scripts/stage-credential-keyring.mjs";
const SUPPORTED_DESKTOP_PLATFORM_KEYS = [
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-arm64",
  "win32-x64",
];

// sharp distributes binary variants for all platforms through optionalDependencies. The pnpm collector of electron-builder 26.17
// collects packages by the lockfile's all-platform graph, and brings darwin/linux/other-architecture win32 variants (Mach-O/ELF,
// about 110MB uncompressed) all into app.asar: this both bloats the installer and gets sent by signApp into Windows signing,
// triggering a 0x8010006a cascade failure (seen in CI on 2026-10-26; the signing hook now skips by PE magic number).
// Each target platform keeps only the one set of variants actually resolved at runtime.
const SHARP_VARIANT_PACKAGES = [
  "sharp-win32-x64",
  "sharp-win32-arm64",
  "sharp-darwin-x64",
  "sharp-darwin-arm64",
  "sharp-libvips-darwin-x64",
  "sharp-libvips-darwin-arm64",
  "sharp-linux-x64",
  "sharp-linux-arm64",
  "sharp-libvips-linux-x64",
  "sharp-libvips-linux-arm64",
  "sharp-linuxmusl-x64",
  "sharp-linuxmusl-arm64",
  "sharp-libvips-linuxmusl-x64",
  "sharp-libvips-linuxmusl-arm64",
];

const SHARP_VARIANTS_BY_PLATFORM = {
  "win32-x64": ["sharp-win32-x64"],
  "win32-arm64": ["sharp-win32-arm64"],
  "darwin-x64": ["sharp-darwin-x64", "sharp-libvips-darwin-x64"],
  "darwin-arm64": ["sharp-darwin-arm64", "sharp-libvips-darwin-arm64"],
  "linux-x64": ["sharp-linux-x64", "sharp-libvips-linux-x64"],
  "linux-arm64": ["sharp-linux-arm64", "sharp-libvips-linux-arm64"],
};

function assertSupportedTargetPlatformKey(targetPlatformKey) {
  if (!SUPPORTED_DESKTOP_PLATFORM_KEYS.includes(targetPlatformKey)) {
    throw new Error(`不支持的桌面目标平台: ${targetPlatformKey}`);
  }
}

export function createDesktopNativePackagePrunePatterns(targetPlatformKey) {
  assertSupportedTargetPlatformKey(targetPlatformKey);

  const keyringVariants = [
    "darwin-arm64",
    "darwin-x64",
    "win32-arm64",
    "win32-x64",
    "linux-arm64",
    "linux-x64",
  ].map(keyringPlatformPackage);
  keyringVariants.push(
    "@napi-rs/keyring-linux-arm64-musl",
    "@napi-rs/keyring-linux-x64-musl",
    "@napi-rs/keyring-win32-ia32-msvc",
    "@napi-rs/keyring-freebsd-x64",
    "@napi-rs/keyring-linux-riscv64-gnu",
    "@napi-rs/keyring-linux-arm-gnueabihf",
  );
  return [
    ...keyringVariants
      .filter((name) => name !== keyringPlatformPackage(targetPlatformKey))
      .map((name) => `!node_modules/${name}/**`),
    // PDF preview is already bundled into the renderer by Vite, and the Canvas optional dependency of pdfjs-dist
    // serves only Node rendering; the 8 sets of Canvas native files installed cross-platform by pnpm should not go into the desktop installer.
    "!node_modules/@napi-rs/canvas/**",
    "!node_modules/@napi-rs/canvas-*/**",
    // The Linux prebuild is copied into node-pty in beforePack; the source platform package itself is not part of the desktop runtime.
    "!node_modules/@lydell/node-pty-*/**",
    // The desktop runtime uses the target prebuild uniformly; build products compiled on the installing machine or ABI bin caches must not go into the cross-platform package.
    "!node_modules/node-pty/build/**",
    "!node_modules/node-pty/bin/**",
    ...SUPPORTED_DESKTOP_PLATFORM_KEYS.filter((key) => key !== targetPlatformKey).map(
      (key) => `!node_modules/node-pty/prebuilds/${key}/**`,
    ),
    // Prune the non-target-platform @img/sharp variants; the target platform variant is confirmed by the violation check below as a backstop.
    ...SHARP_VARIANT_PACKAGES.filter(
      (name) => !SHARP_VARIANTS_BY_PLATFORM[targetPlatformKey].includes(name),
    ).map((name) => `!node_modules/@img/${name}/**`),
  ];
}

function normalizeAsarPath(path) {
  const normalized = path.trim().replaceAll("\\", "/");
  return normalized.startsWith("/") ? normalized : `/${normalized}`;
}

export function parseAsarListWithPackState(output) {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = /^(pack|unpack)\s*:\s*(.+)$/.exec(line);
      if (!match) {
        throw new Error(`无法解析 asar pack state: ${line}`);
      }
      return { packState: match[1], path: normalizeAsarPath(match[2]) };
    });
}

function isNativeRuntimeFile(path, targetPlatformKey) {
  if (/\.(?:node|dll|dylib|exe)$/i.test(path)) return true;
  return path === `/node_modules/node-pty/prebuilds/${targetPlatformKey}/spawn-helper`;
}

export function findDesktopNativePackageViolations(entries, targetPlatformKey) {
  assertSupportedTargetPlatformKey(targetPlatformKey);
  const violations = [];

  for (const entry of entries) {
    const { packState, path } = entry;

    if (
      path === "/node_modules/@napi-rs/canvas" ||
      path.startsWith("/node_modules/@napi-rs/canvas/") ||
      path.startsWith("/node_modules/@napi-rs/canvas-")
    ) {
      violations.push(`不应打包 renderer 无需的 Canvas native: ${path}`);
      continue;
    }

    const keyringMatch = /^\/node_modules\/(@napi-rs\/keyring-[a-z0-9-]+)(?:\/|$)/.exec(path);
    if (keyringMatch && keyringMatch[1] !== keyringPlatformPackage(targetPlatformKey)) {
      violations.push(`keyring 包含非目标平台变体: ${keyringMatch[1]}`);
      continue;
    }

    // If the pruning rules miss something or the collector behavior regresses, non-target-platform @img/sharp variants must fail closed here.
    const sharpVariantMatch = /^\/node_modules\/@img\/(sharp-[a-z0-9-]+)(?:\/|$)/.exec(path);
    if (
      sharpVariantMatch &&
      !SHARP_VARIANTS_BY_PLATFORM[targetPlatformKey].includes(sharpVariantMatch[1])
    ) {
      violations.push(`sharp 包含非目标平台变体: ${sharpVariantMatch[1]} ${path}`);
      continue;
    }

    if (path.startsWith("/node_modules/@lydell/node-pty-")) {
      violations.push(`不应打包仅用于准备 prebuild 的平台源包: ${path}`);
      continue;
    }

    if (
      path.startsWith("/node_modules/node-pty/build/") ||
      path.startsWith("/node_modules/node-pty/bin/")
    ) {
      violations.push(`不应打包安装机生成的 node-pty 产物: ${path}`);
      continue;
    }

    const nodePtyPrebuildMatch = /^\/node_modules\/node-pty\/prebuilds\/([^/]+)/.exec(path);
    if (nodePtyPrebuildMatch && nodePtyPrebuildMatch[1] !== targetPlatformKey) {
      violations.push(`node-pty 包含非目标平台 prebuild: ${path}`);
      continue;
    }

    if (isNativeRuntimeFile(path, targetPlatformKey) && packState !== "unpack") {
      violations.push(`native 文件仍作为 packed payload 留在 app.asar: ${path}`);
    }
  }

  return violations;
}
