import { materializeForgeBuiltinProviderConfig } from "@spark/services/node";

declare const __FORGE_BUILTIN_PROVIDER_CONFIG_JSON__: string | undefined;

export interface MaterializeBundledForgeBuiltinProviderConfigOptions {
  readonly environmentConfigRoot: string;
  readonly content: string;
}

/** 返回构建时嵌入远端 Server 的 Spark Built-in Provider Config。 */
export function readBundledForgeBuiltinProviderConfig(): string {
  if (typeof __FORGE_BUILTIN_PROVIDER_CONFIG_JSON__ !== "string") {
    throw new Error("This build does not embed the Spark Built-in Provider Config");
  }
  return __FORGE_BUILTIN_PROVIDER_CONFIG_JSON__;
}

/**
 * 将 Spark Built-in Config 原子物化到所属环境的固定资源副本。
 * 升级前退出旧进程；不保留按内容 hash 增长的历史文件。
 */
export async function materializeBundledForgeBuiltinProviderConfig(
  options: MaterializeBundledForgeBuiltinProviderConfigOptions,
): Promise<string> {
  return materializeForgeBuiltinProviderConfig(options);
}
