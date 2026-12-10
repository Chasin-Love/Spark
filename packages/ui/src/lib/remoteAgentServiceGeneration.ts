// The renderer-local monotonic generation of the Remote workspace service proxy.
// The session registration entry pre-allocates it, and async consumers then read the same generation by object identity, so out-of-order effects never switch back.
const generations = new WeakMap<object, number>();
let nextGeneration = 1;

export function remoteAgentServiceGeneration(agentService: object): number {
  const existing = generations.get(agentService);
  if (existing !== undefined) return existing;

  const generation = nextGeneration++;
  generations.set(agentService, generation);
  return generation;
}
