import type { UpstreamReplayFixture } from "./upstream-replay-server.js";

// MCP replay reuses the generic matcher and count constraints, and the fixture also satisfies the replay rules' shape.
export type DataPlaneTurnFixture = UpstreamReplayFixture & {
  match: { lastUserMessageIncludes: string[] };
  response: { body: string };
};

/** The account data plane replays by the last user message; the non-streaming title bypass returns a JSON message. */
function createDataPlaneTurnResponder(
  fixtures: readonly DataPlaneTurnFixture[],
  options: { fallbackBody: string; title: { id: string; text: string } },
) {
  return (requestBody: string) => {
    const request = JSON.parse(requestBody) as {
      stream?: boolean;
      messages?: Array<{ role: string; content: unknown }>;
    };
    if (request.stream !== true)
      return JSON.stringify({
        id: options.title.id,
        type: "message",
        role: "assistant",
        model: "GLM-5.2",
        content: [{ type: "text", text: options.title.text }],
        stop_reason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 4 },
      });
    const messages = request.messages ?? [];
    const lastUser = JSON.stringify(
      messages.findLast((message) => message.role === "user")?.content,
    );
    return (
      fixtures.find((fixture) =>
        fixture.match.lastUserMessageIncludes.every((marker) => lastUser?.includes(marker)),
      )?.response.body ?? options.fallbackBody
    );
  };
}

export function createCodingPlanDataPlaneResponse(
  fixtures: readonly DataPlaneTurnFixture[] | null,
  options: { fallbackBody: string; title: { id: string; text: string } },
) {
  // Reason: the default account mock once returned SSE unconditionally and non-streaming title requests could not be parsed; now respond by the request's protocol uniformly.
  return {
    body: createDataPlaneTurnResponder(fixtures ?? [], options),
    headers: dataPlaneResponseHeaders,
  };
}

/** Pick the response type by the request's protocol: a non-streaming title request returns JSON, a model turn returns SSE. */
export function dataPlaneResponseHeaders(requestBody: string): Record<string, string> {
  return {
    "content-type":
      JSON.parse(requestBody).stream !== true
        ? "application/json; charset=utf-8"
        : "text/event-stream; charset=utf-8",
  };
}
