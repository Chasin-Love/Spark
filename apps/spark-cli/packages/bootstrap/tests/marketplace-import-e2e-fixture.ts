import { addSparkPluginMarketplace } from "../src/plugins.js";

// The popover calling convention: source is free text; pluginStorageRoot is derived from config in the real runtime,
// explicitly overridden here to a temp directory for isolation, equivalent to "importing in another clean workspace".
export function addViaFacade(source: string, storageRoot: string, workingDirectory: string) {
  return addSparkPluginMarketplace({
    source,
    pluginStorageRoot: storageRoot,
    workingDirectory,
    skipUserConfig: true,
  });
}
