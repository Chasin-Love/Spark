// Capability read of cross-turn session event subscription on the runtime.
//
// A module of its own because it has two consumers in different venues: headless (`prompt-command.ts`) and TUI
// (`tui-prompt-handler.ts` -> `tui-session-event-relay.ts`). The capability reader must be independent of any
// venue: placed in a headless-only module, the TUI side would have to import a reader named Headless from a
// module named headless - the name would lie about the behavior. It only answers whether this runtime can subscribe across turns.
import type { SessionEvent } from "@spark/contracts";

/**
 * Dynamically reads a function member from `unknown`.
 *
 * Takes `unknown` and probes properties dynamically, **not** to defend against a real `AgentRuntime` (whose members are all
 * required), but because `RunDependencies.createSparkApp` is a public injection point (the cli-types.ts comment
 * says "tests, embedders"), so a stand-in runtime can be any shape. Writing `?.` against required members gets
 * judged by TS as an always-true condition - so the boundary is here, expressed with one explicit dynamic read.
 */
export const readRuntimeFunction = (
  source: unknown,
  key: string,
): ((...args: never[]) => unknown) | undefined => {
  if (!source || typeof source !== "object") return undefined;
  const value = (source as Record<string, unknown>)[key];
  return typeof value === "function" ? (value as (...args: never[]) => unknown) : undefined;
};

type RuntimeEventSubscriber = (sink: {
  onSessionEvent: (event: SessionEvent) => void;
}) => () => void;

/**
 * Reads the cross-turn event subscription of the runtime.
 *
 * **No silent degradation**: when the subscription cannot be obtained, returns `undefined`; the caller falls back to per-turn `onEvent` (single-turn visible,
 * same as before the change). This is the honest answer of "this host lacks this capability", not faking a subscription.
 */
export const readRuntimeEventSubscriber = (
  runtime: unknown,
): RuntimeEventSubscriber | undefined => {
  const subscribe = readRuntimeFunction(runtime, "subscribeEvents");
  if (!subscribe) return undefined;
  return (sink) => {
    const detach = (subscribe as (s: unknown) => unknown).call(runtime, sink);
    return typeof detach === "function" ? (detach as () => void) : () => undefined;
  };
};
