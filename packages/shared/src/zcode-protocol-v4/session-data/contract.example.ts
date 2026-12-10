/**
 * Standard call example of protocol-session-data: the payload the Host sends when measuring and deleting data for a project, and the CLI's reply.
 */
import type { V4SessionDataParams, V4SessionDataPurgeResult } from "./contract.js";

/** Sessions are given by root ID, descendant sessions are found by the CLI itself; the directory is used only for memory. */
export const exampleSessionDataParams: V4SessionDataParams = {
  sessionIds: ["sess_1", "sess_2"],
  directories: [{ workspacePath: "/work/site" }],
};

/** sess_2 is kept because it is still running; the directory memory deletes 40 bytes. */
export const exampleSessionDataPurgeResult: V4SessionDataPurgeResult = {
  deleted: [{ sessionId: "sess_1", bytes: 2048 }],
  kept: [
    { sessionId: "sess_2", reason: "running" },
    { sessionId: "sess_3", reason: "referenced" },
  ],
  failed: [],
  memory: [{ workspacePath: "/work/site", bytes: 40 }],
};
