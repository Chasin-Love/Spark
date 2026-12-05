import { parsePluginManifest } from "./index.js";
/** The first load and hot update share the manifest parsing rules.*/
export const manifestExample = parsePluginManifest({ name: "example", version: "1.0.0" });
