import { createHash } from "node:crypto";
import { join } from "node:path";

export function resolveSparkBuiltinClientPlatform(): string {
  const target = process.platform === "win32" ? "windows" : process.platform;
  const arch =
    process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : process.arch;
  return `${target}-${arch}`;
}

export interface SparkBuiltinCachePathOptions {
  readonly environmentConfigRoot: string;
  readonly platform: string;
  readonly appVersion: string;
  readonly sparkEndpointOrigin: string;
}

export interface SparkBuiltinCachePaths {
  readonly activeFilePath: string;
  readonly controlFilePath: string;
}

/** Isolates Active/LKG by platform and App version; the path itself is the compatibility scope. */
export function resolveSparkBuiltinCachePaths(
  options: SparkBuiltinCachePathOptions,
): SparkBuiltinCachePaths {
  const platform = normalizeSegment(options.platform, "platform");
  const appVersion = normalizeSegment(options.appVersion, "appVersion");
  const endpointKey = createSparkBuiltinEndpointKey(options.sparkEndpointOrigin);
  const directory = join(
    options.environmentConfigRoot,
    "runtime",
    "provider",
    platform,
    appVersion,
    endpointKey,
  );
  return {
    activeFilePath: join(directory, "zcode-builtin.json"),
    controlFilePath: join(directory, "zcode-builtin-refresh.json"),
  };
}

/** Normalizes the Spark control-plane Origin and maps it to a safe, stable cache path segment with negligible collision risk. */
export function createSparkBuiltinEndpointKey(sparkEndpointOrigin: string): string {
  const normalized = normalizeSparkBuiltinEndpointOrigin(sparkEndpointOrigin);
  const digest = createHash("sha256").update(normalized).digest("hex").slice(0, 32);
  return `endpoint-${digest}`;
}

export function normalizeSparkBuiltinEndpointOrigin(value: string): string {
  const normalized = value.trim();
  if (!normalized) throw new Error("Built-in Endpoint Origin cannot be empty");
  const url = new URL(normalized);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Built-in Endpoint Origin supports only HTTP(S)");
  }
  return url.origin;
}

function normalizeSegment(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized || normalized === "." || normalized === ".." || /[\\/]/u.test(normalized)) {
    throw new Error(`Built-in ${name} is not a valid path segment`);
  }
  return normalized;
}
