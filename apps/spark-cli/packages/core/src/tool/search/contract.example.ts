import { ToolSearchAnnouncementSchema, projectToolReferences } from "./contract.js";

/** The same original history can generate either kind of request; the caller does not store projection results as new history. */
export function exampleToolSearchModeSwitch(
  entries: Parameters<typeof projectToolReferences>[0],
  tools: Parameters<typeof projectToolReferences>[2],
) {
  return {
    local: projectToolReferences(entries, "local", tools),
    native: projectToolReferences(entries, "native", tools),
  };
}

/** The name delta carries no connection state; old strict readers still recognize it. */
export const namesDeltaExample = ToolSearchAnnouncementSchema.parse({
  addedNames: ["Example"],
  removedNames: [],
  readdedNames: [],
});
