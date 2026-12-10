import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseEnv } from "node:util";
import { pathToFileURL } from "node:url";
import { tsImport } from "tsx/esm/api";

const repositoryRoot = resolve(import.meta.dirname, "..");

/** @param {{root?: string, env?: Record<string, string | undefined>}} options */
export async function resolveBuiltinProviderBuildEnvironment({
  root = repositoryRoot,
  env = process.env,
} = {}) {
  let value = env.SPARK_ENV;
  if (!value?.trim()) {
    const files = [
      ".env",
      ...(env.NODE_ENV === "production"
        ? [".env.production"]
        : [".env.development", ".env.development.local"]),
    ];
    for (const file of files) {
      let content;
      try {
        content = await readFile(resolve(root, file), "utf8");
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
      const parsed = parseEnv(content);
      if (parsed.SPARK_ENV !== undefined) value = parsed.SPARK_ENV;
    }
  }
  const normalized = value?.trim().toLowerCase() || "test";
  if (normalized !== "test" && normalized !== "production") {
    throw new Error(`Invalid SPARK_ENV for Built-in Provider build: ${normalized}`);
  }
  return normalized;
}

/** @param {{root?: string, env?: Record<string, string | undefined>}} options */
export async function loadBuiltinProviderConfig({ root = repositoryRoot, env = process.env } = {}) {
  const environment = await resolveBuiltinProviderBuildEnvironment({ root, env });
  const filename = environment === "production" ? "zcode-builtin.json" : "zcode-builtin.test.json";
  const sourcePath = resolve(root, "config/provider", filename);
  try {
    const content = await readFile(sourcePath, "utf8");
    // Reuse the runtime's full Release validation at build time, avoiding a Schema incompatibility discovered only after packaging succeeds.
    // tsx only lets build tooling load repository TS; it does not enter the product bundle, and the validation rules are not duplicated.
    // The drive letter of a Windows absolute path is treated as a protocol by ESM; converting to a file URL gives all platforms the same loading entry.
    const { decodeSparkBuiltinRelease } = await tsImport(
      pathToFileURL(resolve(repositoryRoot, "packages/provider-node/src/zcode-builtin-release.ts"))
        .href,
      import.meta.url,
    );
    decodeSparkBuiltinRelease(JSON.parse(content));
    return { environment, sourcePath, content };
  } catch (error) {
    throw new Error(`Invalid Built-in Provider config (${environment}): ${sourcePath}`, {
      cause: error,
    });
  }
}

/** @param {{directory: string, root?: string, env?: Record<string, string | undefined>}} options */
export async function stageBuiltinProviderConfig({ directory, ...options }) {
  const config = await loadBuiltinProviderConfig(options);
  await mkdir(directory, { recursive: true });
  // Bootstrap may reuse the JS, but it must not also reuse the previous environment's / previous version's standalone configuration resources.
  await writeFile(resolve(directory, "zcode-builtin.json"), config.content, "utf8");
  return config;
}
