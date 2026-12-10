import {
  forgeProtocolMethods,
  forgePluginsReferenceCatalogResultSchema,
  type ForgePluginsReferenceCatalogParams,
} from "@spark/shared";
import type { ForgeProtocolClient } from "#src/forge-agent/forgeProtocolClient.js";

/** 旧协议严格校验响应；新展示字段走独立入口，只有 -32601 能证明旧 Agent 不支持。 */
export async function requestPluginReferenceCatalog(
  client: Pick<ForgeProtocolClient, "request">,
  params: ForgePluginsReferenceCatalogParams,
) {
  try {
    return await client.request(
      forgeProtocolMethods.pluginsReferenceCatalogWithCategory,
      params,
      forgePluginsReferenceCatalogResultSchema,
    );
  } catch (error) {
    if (!(typeof error === "object" && error !== null && "code" in error && error.code === -32601))
      throw error;
    return client.request(
      forgeProtocolMethods.pluginsReferenceCatalog,
      params,
      forgePluginsReferenceCatalogResultSchema,
    );
  }
}
