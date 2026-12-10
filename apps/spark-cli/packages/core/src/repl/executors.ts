import { runInContext, type Context } from "node:vm";
import {
  instrumentForContextPersistence,
  parseReplCode,
  rewriteDynamicImportsForRepl,
} from "./instrument.js";

/**
 * ReplExecutor - the 'execution + cross-call persistence' strategy seam (A-ready).
 *
 * NodeReplSession.run calls only executor.run; swapping the implementation swaps the route:
 * - Route B (current): IifeContextExecutor - instrument top-level declarations -> async-IIFE -> runInContext.
 * - Route A (future, needs --experimental-vm-modules): SourceTextModuleExecutor - harvest-version instrument
 *   -> SourceTextModule.evaluate -> harvest the namespace. The body stays; only this implementation is replaced.
 *
 * Contract: return the completion value; throw on error (NodeReplSession's try/catch normalizes it into a structured error).
 * signal supports cancellation (timeout/stop).
 */
export interface ReplExecutor {
  run(
    code: string,
    context: Context,
    signal?: AbortSignal,
    syncTimeoutMs?: number,
  ): Promise<unknown>;
}

/**
 * The route B executor: parses user code, instruments top-level declarations so they copy into the persistent context (globalThis),
 * then wraps them in an async IIFE for top-level await and executes with runInContext on the persistent context.
 *
 * Parse failure -> falls back to the original code (instrument must never crash the run); top-level const/let then does not persist but still runs.
 */
export class IifeContextExecutor implements ReplExecutor {
  async run(
    code: string,
    context: Context,
    signal?: AbortSignal,
    syncTimeoutMs = 5_000,
  ): Promise<unknown> {
    if (signal?.aborted) {
      throw abortReason(signal);
    }
    // instrument: injects the globalThis assignment after top-level declarations. Parse failure falls back to the code as-is.
    const rewrittenCode = rewriteDynamicImportsForRepl(code);
    const rewrittenParsed = parseReplCode(rewrittenCode);
    const effectiveCode =
      "ast" in rewrittenParsed
        ? instrumentForContextPersistence(rewrittenCode, rewrittenParsed.ast)
        : rewrittenCode;

    // Wrapped as an async IIFE to support top-level await. Dynamic loading uses the injected importModule (see NodeReplSession.buildContext),
    // and importModuleDynamically is not passed, to avoid triggering vm's --experimental-vm-modules requirement.
    const wrapped = `(async () => {\n${effectiveCode}\n})()`;
    // A Promise race can only cancel async code that has handed control back to the event loop; `while(true){}`
    // would occupy the agent thread forever, leaving the outer timeout/AbortSignal timer no chance to run.
    // vm's own synchronous execution budget is enforced by the V8 interrupt check, which truly breaks a synchronous infinite loop. The budget covers only
    // runInContext's synchronous stretch; async waiting after an await is still the AbortSignal race's job.
    const promise = runInContext(wrapped, context, {
      timeout: Math.max(1, Math.trunc(syncTimeoutMs)),
    }) as Promise<unknown>;

    return signal ? await raceAbort(promise, signal) : await promise;
  }
}

function abortReason(signal: AbortSignal): unknown {
  // AbortSignal.timeout's reason is a TimeoutError. Uniformly rewriting it as AbortError would make
  // an MCP hard timeout indistinguishable from a user-initiated stop, and deny accurate kernel-reset recovery guidance.
  const reason = signal.reason;
  if (reason && typeof reason === "object" && "name" in reason) return reason;
  return new DOMException(typeof reason === "string" ? reason : "aborted", "AbortError");
}

/** Races the promise against signal.abort: on abort, rejects immediately with signal.reason, otherwise passes the promise result through.*/
function raceAbort(promise: Promise<unknown>, signal: AbortSignal): Promise<unknown> {
  if (signal.aborted) {
    return Promise.reject(abortReason(signal));
  }
  return new Promise<unknown>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}
