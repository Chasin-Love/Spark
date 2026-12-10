import { z } from "zod";
import { sparkPluginUserConfigOptionSchema } from "@spark/shared";
import type { PluginManifest } from "@spark/contracts";
import { isRecord } from "../helpers.js";

const DEFAULT_VERSION = "0.0.0";
const PLUGIN_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;
// Extension fields of an external manifest must not penetrate the strict protocol; reuse the known-field validation, and in particular sensitive must not be dropped.
const pluginUserConfigSchema = z.record(z.string(), sparkPluginUserConfigOptionSchema.strip());

/** A legal plugin name in the manifest; returns undefined when not legal. Diagnostics use it to still mark the plugin when parsing fails.*/
export function pluginManifestName(parsed: unknown): string | undefined {
  if (!isRecord(parsed)) return undefined;
  const name = typeof parsed.name === "string" ? parsed.name.trim() : "";
  return PLUGIN_NAME_PATTERN.test(name) ? name : undefined;
}

/** The manifest identity and field validation shared by startup discovery and MCP config loading; throws when not legal.*/
export function parsePluginManifest(parsed: unknown): PluginManifest {
  if (!isRecord(parsed)) throw new Error("Manifest must be a JSON object");
  const name = pluginManifestName(parsed);
  if (name === undefined) {
    const raw = typeof parsed.name === "string" ? parsed.name.trim() : "";
    throw new Error(`Invalid plugin name: ${raw}`);
  }
  return {
    ...parsed,
    name,
    version: typeof parsed.version === "string" ? parsed.version : DEFAULT_VERSION,
    ...(parsed.userConfig !== undefined
      ? { userConfig: pluginUserConfigSchema.parse(parsed.userConfig) }
      : {}),
  } as PluginManifest;
}
