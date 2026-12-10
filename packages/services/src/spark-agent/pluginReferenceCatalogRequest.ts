import {
  forgeProtocolMethods,
  sparkPluginsReferenceCatalogResultSchema,
  type SparkPluginsReferenceCatalogParams,
} from "@spark/shared";
import type { ForgeProtocolClient } from "#src/spark-agent/forgeProtocolClient.js";

/** The old protocol validates the response strictly; new display fields go through a separate entry, and only -32601 can prove that an old Agent does not support them. */
export async function requestPluginReferenceCatalog(
  client: Pick<ForgeProtocolClient, "request">,
  params: SparkPluginsReferenceCatalogParams,
) {
  try {
    return await client.request(
      forgeProtocolMethods.pluginsReferenceCatalogWithCategory,
      params,
      sparkPluginsReferenceCatalogResultSchema,
    );
  } catch (error) {
    if (!(typeof error === "object" && error !== null && "code" in error && error.code === -32601))
      throw error;
    return client.request(
      forgeProtocolMethods.pluginsReferenceCatalog,
      params,
      sparkPluginsReferenceCatalogResultSchema,
    );
  }
}
