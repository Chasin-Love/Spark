/** Reads only replayable JSON requests and does not consume the Request held by the Adapter. */
export async function readModelRequestBody(
  url: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
): Promise<Record<string, unknown> | undefined> {
  const body = init?.body;
  const text =
    typeof body === "string"
      ? body
      : body instanceof ArrayBuffer || ArrayBuffer.isView(body)
        ? new TextDecoder().decode(body)
        : url instanceof Request && body == null
          ? await url.clone().text()
          : undefined;
  if (!text) return;
  const payload = record(JSON.parse(text));
  // Pre-auth was once mixed into the Map and usage stats; observe only actual inference requests, and byte bodies must not be missed.
  if (typeof payload.model === "string" && ("messages" in payload || "input" in payload))
    return payload;
}

/** Observes only raw usage numbers and does not save the response or thinking body. */
export interface ObservedUsage {
  reasoningTokens: number | null;
}
function record(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" ? (input as Record<string, unknown>) : {};
}
function observePayload(text: string, usage: ObservedUsage) {
  try {
    const payload = record(JSON.parse(text));
    const raw = record(payload.usage ?? record(payload.response).usage);
    const value =
      raw.reasoning_tokens ??
      record(raw.completion_tokens_details).reasoning_tokens ??
      record(raw.output_tokens_details).reasoning_tokens;
    if (typeof value === "number" && Number.isFinite(value) && value >= 0)
      usage.reasoningTokens = value;
  } catch {
    /* Non-JSON SSE control frames contain no usage. */
  }
}
export async function observeUsage(response: Response, usage: ObservedUsage): Promise<Response> {
  if (!response.ok || !response.body) return response;
  const type = response.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const bytes = await response.arrayBuffer();
    observePayload(new TextDecoder().decode(bytes), usage);
    return new Response(bytes, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }
  if (!type.includes("text/event-stream")) return response;
  const decoder = new TextDecoder();
  let pending = "";
  const line = (text: string) => {
    if (text.startsWith("data:") && text.includes('"usage"'))
      observePayload(text.slice(5).trim(), usage);
  };
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      pending += decoder.decode(chunk, { stream: true });
      let end = pending.indexOf("\n");
      while (end >= 0) {
        line(pending.slice(0, end));
        pending = pending.slice(end + 1);
        end = pending.indexOf("\n");
      }
      controller.enqueue(chunk);
    },
    flush() {
      pending += decoder.decode();
      if (pending) line(pending);
    },
  });
  return new Response(response.body.pipeThrough(transform), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
