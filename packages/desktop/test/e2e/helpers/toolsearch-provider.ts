import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  E2ENetworkCaptureArtifact,
  E2ENetworkCaptureRecord,
} from "./network-capture-proxy.js";

export const TOOLSEARCH_CALL_ID = "toolu_e2e_toolsearch";
export const TOOLSEARCH_TODO_CALL_ID = "toolu_e2e_toolsearch_todo";
export const TOOLSEARCH_DONE = "E2E_TOOLSEARCH_DONE";
export const TOOLSEARCH_NOTICE = "The following deferred tools are now available via ToolSearch.";
// Deferred built-in tool for the search sample. TodoWrite became permanent, so the always-registered, side-effect-free,
// empty-object-input TodoRead is used instead; a new session reads an empty list.
export const TOOLSEARCH_DEFERRED_TOOL = "TodoRead";

export interface ToolSearchBlock {
  type: string;
  id?: string;
  name?: string;
  text?: string;
  tool_use_id?: string;
  tool_name?: string;
  is_error?: boolean;
  content?: string | ToolSearchBlock[];
}
export interface ToolSearchRequest {
  model: string;
  stream?: boolean;
  tools?: Array<{ name: string; defer_loading?: boolean; input_schema?: unknown }>;
  messages: Array<{ role: string; content: string | ToolSearchBlock[] }>;
  system?: unknown;
}
export type ToolSearchRecord = E2ENetworkCaptureRecord & { requestJson: ToolSearchRequest };

export function toolSearchBlocks(body: ToolSearchRequest): ToolSearchBlock[] {
  return body.messages.flatMap((message) =>
    Array.isArray(message.content) ? message.content : [],
  );
}

export function isToolSearchCompact(body: ToolSearchRequest): boolean {
  return JSON.stringify(body).includes("Your task is to create a detailed summary");
}

interface ToolSearchFixtureResponse {
  id: string;
  stage: string;
  response: { statusCode: number; headers: Record<string, string>; body: string };
}

/** Read only case-local responses; a missing stage fails directly, so a promoted fixture cannot degenerate into an unused registration. */
export async function loadToolSearchResponses(caseName: string) {
  const path = resolve("test/e2e/fixtures/upstream/conversation-session", `${caseName}.json`);
  const file = JSON.parse(await readFile(path, "utf8")) as {
    version: number;
    caseName: string;
    fixtures: ToolSearchFixtureResponse[];
  };
  if (file.version !== 1 || file.caseName !== caseName)
    throw new Error(`Invalid ToolSearch fixture: ${path}`);
  const stages = new Map<string, ToolSearchFixtureResponse>();
  for (const fixture of file.fixtures) {
    if (!fixture.stage || stages.has(fixture.stage) || typeof fixture.response.body !== "string")
      throw new Error(`Invalid or duplicate ToolSearch fixture stage: ${fixture.stage}`);
    stages.set(fixture.stage, fixture);
  }
  return {
    get(stage: string) {
      const fixture = stages.get(stage);
      if (!fixture) throw new Error(`Missing ToolSearch fixture: ${caseName}/${stage}`);
      return fixture;
    },
  };
}

/** Keep the original request stage orchestration; both body and tool arguments come from static fixtures. */
export function toolSearchResponseStage(body: ToolSearchRequest): string {
  const text = JSON.stringify(body.messages);
  if (isToolSearchCompact(body)) return "summary";
  if (!text.includes("E2E_TOOLSEARCH_") || !body.tools?.length) return "auxiliary";
  if (text.includes("E2E_TOOLSEARCH_SETTINGS")) {
    const latestInput = body.messages.findLastIndex(
      (message) =>
        message.role === "user" &&
        JSON.stringify(message.content).includes("E2E_TOOLSEARCH_SETTINGS"),
    );
    if (
      !JSON.stringify(body.messages[latestInput]?.content).includes(
        "E2E_TOOLSEARCH_SETTINGS_SEARCH",
      )
    )
      return "done";
    const results = toolSearchBlocks({ ...body, messages: body.messages.slice(latestInput) });
    if (results.some((block) => block.tool_use_id === "toolu_settings_todo")) return "done";
    if (!results.some((block) => block.tool_use_id === "toolu_settings_search"))
      return "settings-search";
    return body.tools?.some((tool) => tool.name === "DeferredToolCall")
      ? "settings-local-todo"
      : "settings-todo";
  }
  if (/E2E_TOOLSEARCH_(COLD|OFF|ON|AFTER|FORK|EDITED)/u.test(text)) return "done";
  if (text.includes("E2E_TOOLSEARCH_CONTINUE")) {
    const partials = [...text.matchAll(/E2E_TOOLSEARCH_PARTIAL_(\d)/gu)];
    const step = Math.max(0, ...partials.map((match) => Number(match[1]))) + 1;
    return step <= 3 ? `partial-${step}` : "done";
  }
  const results = toolSearchBlocks(body).filter((block) => block.type === "tool_result");
  if (text.includes("E2E_TOOLSEARCH_INITIAL")) {
    if (
      body.tools?.some((tool) => tool.name === "ToolSearch") &&
      !results.some((block) => block.tool_use_id === TOOLSEARCH_CALL_ID)
    )
      return "search";
    if (!results.some((block) => block.tool_use_id === TOOLSEARCH_TODO_CALL_ID)) return "todo";
  }
  return "done";
}

export async function readToolSearchRequests(
  marker = "E2E_TOOLSEARCH_",
): Promise<ToolSearchRecord[]> {
  const capturePath = process.env.E2E_PROVIDER_CAPTURE_PATH;
  if (!capturePath) throw new Error("ToolSearch capture path is not configured");
  const artifact = JSON.parse(await readFile(capturePath, "utf8")) as E2ENetworkCaptureArtifact;
  // The close request has no ToolSearch schema; identify it by the functional marker and the main request, so the whole fallback branch is not missed.
  return artifact.records.filter((record) => {
    const body = record.requestJson as ToolSearchRequest | undefined;
    return (
      body?.messages &&
      (body.tools?.length ?? 0) > 0 &&
      JSON.stringify(body.messages).includes(marker) &&
      !isToolSearchCompact(body)
    );
  }) as ToolSearchRecord[];
}
