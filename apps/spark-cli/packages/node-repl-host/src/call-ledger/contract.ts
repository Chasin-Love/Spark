/**
 * Public entry of the node_repl call ledger (apps/spark-cli/docs/design/v2/tool/20-node-repl-call-ledger.md).
 * The main thread opens ledger entries, the two brokers write trusted facts by token, and result assembly only reads facts.
 */
export { createNodeReplCallLedger } from "./ledger.js";
export type {
  NodeReplCallFacts,
  NodeReplCallLedger,
  NodeReplCallLedgerEntry,
  NodeReplOpenCall,
} from "./ledger.js";
export { createNodeReplBrowserBrokerProxy } from "./browser-broker-proxy.js";
export type {
  NodeReplBrowserBrokerProxy,
  NodeReplBrowserBrokerUpstream,
} from "./browser-broker-proxy.js";
