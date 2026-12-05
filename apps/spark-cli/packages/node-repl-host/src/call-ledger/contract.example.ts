import { createNodeReplCallLedger } from "./contract.js";

/** One js call: open an entry -> brokers write facts by token -> result assembly reads facts -> close the entry. */
export function exampleOneCall(): number {
  const ledger = createNodeReplCallLedger();
  const call = ledger.open({ session_id: "session-1", runtime_scope: "main" });
  ledger.resolve(call.token)?.facts.cuaApps.push({ appKey: "darwin:com.apple.notes" });
  const recorded = call.facts.cuaApps.length;
  call.close();
  return recorded;
}
