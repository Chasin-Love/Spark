/**
 * The standard cli-session-data call example: a minimal host loading no session at all (the management-face process case).
 */
import type { SessionDataFilesPort } from "@spark/adapters/storage";
import type { SessionDataHost } from "./contract.js";

export function createExampleSessionDataHost(files: SessionDataFilesPort): SessionDataHost {
  return {
    store: {
      // No session has descendants; a root not in the store is processed by its own ID.
      listOwnedSessionTrees: async (ids) => new Map(ids.map((id) => [id, [id]])),
      listArtifactReferrers: async () => new Map(),
      purgeSessions: async () => {},
    },
    files,
    residency: () => null,
    release: async () => {},
    forgetIndexed: () => {},
  };
}
