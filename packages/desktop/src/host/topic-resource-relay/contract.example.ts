import { createWindowTopicResourceRelay } from "./contract.js";

/** The host injects the realtime connection resolver function; call dispose on the returned object when the window is released. */
export function exampleWindowTopicResourceRelay(
  deps: Parameters<typeof createWindowTopicResourceRelay>[0],
) {
  return createWindowTopicResourceRelay(deps);
}
