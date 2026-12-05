import type { ProviderConfigObject } from "@spark/provider";

/**
 * Spark (47i): the picture badge depends only on the model's declared ability (supportsImage),
 * never on a vendor model name. Every provider is treated the same way. The unused access
 * argument stays so existing callers keep working.
 */
export function shouldShowModelVisionBadge(
  _modelId: string,
  supportsImage: boolean | null | undefined,
  _access?: ProviderConfigObject["access"],
): boolean {
  return supportsImage === true;
}
