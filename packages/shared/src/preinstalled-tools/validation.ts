import type { z } from "zod";

export function validatePreinstalledEntries(
  resource: {
    requiredFiles: string[];
    entries: { name: string; target: string }[];
    runtimeChecks?: { entry: string }[];
    platforms?: { platform: string }[];
    rewrite?: { mode: string }[];
  },
  context: z.RefinementCtx,
) {
  if (
    resource.platforms?.some((target) => target.platform === "win32") &&
    resource.rewrite?.some((rule) => rule.mode === "binary-dir-prefix")
  ) {
    context.addIssue({
      code: "custom",
      path: ["rewrite"],
      message: "Windows resources cannot declare binary-dir-prefix",
    });
  }
  const names = new Set<string>();
  for (const [index, entry] of resource.entries.entries()) {
    if (names.has(entry.name.toLowerCase()))
      context.addIssue({ code: "custom", path: ["entries", index, "name"], message: "Duplicate entry name" });
    names.add(entry.name.toLowerCase());
    if (!resource.requiredFiles.includes(entry.target))
      context.addIssue({
        code: "custom",
        path: ["requiredFiles"],
        message: "The required files must include all entry targets",
      });
  }
  for (const [index, check] of (resource.runtimeChecks ?? []).entries())
    if (!resource.entries.some((entry) => entry.name === check.entry))
      context.addIssue({
        code: "custom",
        path: ["runtimeChecks", index, "entry"],
        message: "The run check must reference an entry of this resource",
      });
}
export function validatePreinstalledCatalog(
  catalog: {
    toolId: string;
    resources: {
      toolId: string;
      platforms: { platform: string; arch: string }[];
      entries: { name: string }[];
    }[];
  }[],
  context: z.RefinementCtx,
) {
  const tools = new Set<string>();
  const entryOwners = new Map<string, string>();
  for (const [index, tool] of catalog.entries()) {
    if (tools.has(tool.toolId))
      context.addIssue({ code: "custom", path: [index, "toolId"], message: "Duplicate tool identity" });
    tools.add(tool.toolId);
    const platforms = new Set<string>();
    for (const [resourceIndex, resource] of tool.resources.entries()) {
      const path = [index, "resources", resourceIndex];
      if (resource.toolId !== tool.toolId)
        context.addIssue({ code: "custom", path, message: "the resource must belong to the current tool" });
      for (const target of resource.platforms) {
        const key = `${target.platform}-${target.arch}`;
        if (platforms.has(key))
          context.addIssue({ code: "custom", path, message: "Only one resource is allowed per platform" });
        platforms.add(key);
      }
      for (const entry of resource.entries) {
        const name = entry.name.toLowerCase();
        const owner = entryOwners.get(name);
        if (owner && owner !== tool.toolId)
          context.addIssue({ code: "custom", path, message: "Different tools cannot share an entry name" });
        entryOwners.set(name, tool.toolId);
      }
    }
  }
}
