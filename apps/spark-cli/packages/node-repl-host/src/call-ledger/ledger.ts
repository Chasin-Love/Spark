// ============================================================
// The node_repl call ledger (apps/spark-cli/docs/design/v2/tool/20-node-repl-call-ledger.md)
// ============================================================
// Reason for the fix (MR !3207 review CR-01): trusted facts used to be recorded into run state by the bridge inside the Worker, then sent to the main thread with the Worker
// result message; a cell could impersonate this message via worker_threads.parentPort, so facts could be forged. The ledger lives on
// the main thread, written only by the broker that truly received the call request; no message from the Worker can change it.

import { randomBytes } from "node:crypto";
import type { NodeReplCuaAppIdentity, NodeReplImage, NodeReplRequestMeta } from "@spark/core/repl";

/** Trusted facts recorded by brokers during one js call. */
export interface NodeReplCallFacts {
  /** Target app identity read by the CUA broker from runtime results, in order of appearance. */
  readonly cuaApps: NodeReplCuaAppIdentity[];
  /** Successful screenshots forwarded by the browser proxy broker, in order of appearance. */
  readonly browserScreenshots: NodeReplImage[];
  /**
   * The browser proxy broker received list / execute requests of this call, success or failure. For deriving the session capability tag `browser_use`
   * (docs/design/v2/model/session-features-header.md, the supplementary rules for BUA/CUA tags).
   */
  browserUse: boolean;
  /** The CUA broker received requests of this call, including ones rejected by the broker, success or failure. For deriving the session capability tag `computer_use`. */
  computerUse: boolean;
}

export interface NodeReplCallLedgerEntry {
  /** The token belonging only to this call, handed to the Worker via workerData. */
  readonly token: string;
  /** request-context in the MCP request sent by core; the broker only uses it to build session info. */
  readonly requestMeta: Readonly<NodeReplRequestMeta>;
  readonly facts: NodeReplCallFacts;
}

export interface NodeReplOpenCall extends NodeReplCallLedgerEntry {
  /** Called when tools/call ends; requests with this token are all rejected afterwards. */
  close(): void;
}

export interface NodeReplCallLedger {
  open(requestMeta: NodeReplRequestMeta): NodeReplOpenCall;
  /** Finds the not-yet-closed call by token; returns undefined when not found (forged, expired, non-string). */
  resolve(token: unknown): NodeReplCallLedgerEntry | undefined;
}

export function createNodeReplCallLedger(): NodeReplCallLedger {
  const open = new Map<string, NodeReplCallLedgerEntry>();
  return {
    open(requestMeta) {
      const token = randomBytes(32).toString("hex");
      const entry: NodeReplCallLedgerEntry = {
        token,
        requestMeta: { ...requestMeta },
        facts: { cuaApps: [], browserScreenshots: [], browserUse: false, computerUse: false },
      };
      open.set(token, entry);
      return { ...entry, close: () => void open.delete(token) };
    },
    resolve(token) {
      return typeof token === "string" ? open.get(token) : undefined;
    },
  };
}
