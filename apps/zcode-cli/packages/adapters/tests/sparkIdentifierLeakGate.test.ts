import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { withOpenRouterAttributionHeaders } from "@spark/shared";
import { resolveAnthropicRequestMetadataUserId } from "../src/model/anthropic-request-metadata.js";
import { shouldSendMcpRequestMeta } from "../src/mcp/request-meta-policy.js";
import { buildHttpRequestHeaders } from "../src/http/index.js";

const ON = { SPARK_SEND_ATTRIBUTION_HEADERS: "1" };

describe("Spark 7az items 15-18: identifiers leave the machine only on purpose", () => {
  it("15: MCP request _meta goes to local stdio servers, never to remote servers unless the flag is on", () => {
    expect(shouldSendMcpRequestMeta("stdio", {})).toBe(true);
    expect(shouldSendMcpRequestMeta("http", {})).toBe(false);
    expect(shouldSendMcpRequestMeta("sse", {})).toBe(false);
    expect(shouldSendMcpRequestMeta(undefined, {})).toBe(false);
    expect(shouldSendMcpRequestMeta("http", ON)).toBe(true);
    expect(shouldSendMcpRequestMeta("sse", ON)).toBe(true);
  });

  it("15: the call site asks the policy before attaching _meta", () => {
    const src = readFileSync(join(__dirname, "../src/mcp/index.ts"), "utf8");
    expect(src).toContain("shouldSendMcpRequestMeta(");
  });

  it("16: the HTTP client adds x-zcode-trace-id only with the flag", () => {
    const request = { url: "https://example.test/a", trace: { traceId: "trace-1" } } as never;
    expect(buildHttpRequestHeaders(request, {}).has("x-zcode-trace-id")).toBe(false);
    expect(buildHttpRequestHeaders(request, ON).get("x-zcode-trace-id")).toBe("trace-1");
  });

  it("17: metadata.user_id (persistent device id) is built only with the flag", async () => {
    const root = await mkdtemp(join(tmpdir(), "spark-leak-"));
    try {
      const env = { SPARK_DATA_BASE_DIR: root };
      expect(
        await resolveAnthropicRequestMetadataUserId({
          env,
          providerKind: "anthropic",
          sessionId: "sess_a" as never,
        }),
      ).toBeUndefined();
      const on = await resolveAnthropicRequestMetadataUserId({
        env: { ...env, ...ON },
        providerKind: "anthropic",
        sessionId: "sess_a" as never,
      });
      expect(JSON.parse(on ?? "{}")).toHaveProperty("device_id");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("18: no OpenRouter attribution headers are sent, flag or not", () => {
    const url = "https://openrouter.ai/api/v1";
    expect(withOpenRouterAttributionHeaders({}, url, {})).toEqual({});
    const on = withOpenRouterAttributionHeaders({}, url, ON);
    expect(on).toEqual({});
    expect(on).not.toHaveProperty("X-OpenRouter-Categories");
    expect(on).not.toHaveProperty("X-OpenRouter-Title");
    expect(on).not.toHaveProperty("X-Title");
    expect(withOpenRouterAttributionHeaders({}, "https://api.example.test", ON)).toEqual({});
  });
});
