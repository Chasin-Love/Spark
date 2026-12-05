import type { JsonObject } from "@spark/model-option-map";

import type { RawRequestBodyCapture } from "./model-option-map-fetch.js";

type ProviderFetch = typeof globalThis.fetch;

/**
 * Spark item 17: a small local server (Ollama on this computer) runs the model's hidden "thinking" by default,
 * and on CPU that thinking can cost 20-60 s before the first visible token. When the outgoing request carries no
 * reasoning choice of its own, ask such a server to skip it. An explicit user choice always wins: the reasoning
 * option map has then already written its field into the body, and this wrapper changes nothing.
 * Fields follow what Ollama honors on its OpenAI-compatible endpoint (reasoning_effort and think); a server that
 * does not know them ignores them, and this wrapper only ever runs for loopback/Ollama-port URLs.
 */
const REASONING_BODY_FIELDS = ["reasoning_effort", "reasoning", "think"] as const;

export function createLocalThinkingOffDefaultFetch(input: {
  readonly capture?: RawRequestBodyCapture;
  readonly fetch: ProviderFetch;
}): ProviderFetch {
  return async (request, init) => {
    const bodyText =
      typeof init?.body === "string"
        ? init.body
        : request instanceof Request
          ? await request.clone().text()
          : undefined;
    if (bodyText === undefined) return input.fetch(request, init);
    let body: JsonObject;
    try {
      const parsed: unknown = JSON.parse(bodyText);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        return input.fetch(request, init);
      }
      body = parsed as JsonObject;
    } catch {
      return input.fetch(request, init);
    }
    if (REASONING_BODY_FIELDS.some((field) => field in body)) {
      return input.fetch(request, init);
    }
    // JsonObject is read-only; the patch is a fresh object, never a mutation.
    const patched: JsonObject = { ...body, reasoning_effort: "none", think: false };
    if (input.capture) input.capture.body = patched;
    const patchedBody = JSON.stringify(patched);
    if (request instanceof Request) {
      return input.fetch(new Request(request, { ...init, body: patchedBody }));
    }
    return input.fetch(request, { ...init, body: patchedBody });
  };
}
