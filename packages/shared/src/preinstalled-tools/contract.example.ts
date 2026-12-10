import {
  resolvePreinstalledToolsCatalog,
  resolvePreinstalledToolsRelease,
  type PreinstalledToolCatalogEntry,
} from "@spark/shared/preinstalled-tools";

export const previewReleaseExample = resolvePreinstalledToolsRelease({
  runtimeEnv: "production",
  productFlavor: "preview",
});

/** Only published entries can be assembled; the base address is given by the caller per region or override variable. */
export function publishedResourceExample(entry: PreinstalledToolCatalogEntry) {
  return resolvePreinstalledToolsCatalog([entry], "darwin", "arm64", [
    "https://cdn.example.com/zcode/preinstalled-tools",
  ]).tools;
}
