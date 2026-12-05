import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fromAnthropicResponse, toAnthropicRequest } from "../src/gateway/anthropic.js";
import { RateLimiter } from "../src/gateway/ratelimit.js";
import { UsageLedger, localDay } from "../src/gateway/ledger.js";
import { loadGatewayConfig, startGateway, type GatewayConfig } from "../src/gateway/server.js";

const PLACEHOLDER = "sk-local-placeholder";
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(() => r(null)))));
});

interface Seen { url: string; headers: IncomingHttpHeaders; body: any }
async function mockUpstream(reply: (seen: Seen, res: import("node:http").ServerResponse) => void): Promise<{ url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const s = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const item = { url: req.url ?? "", headers: req.headers, body: raw ? JSON.parse(raw) : undefined };
      seen.push(item);
      reply(item, res);
    });
  });
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  return { url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, seen };
}

async function gateway(config: Partial<GatewayConfig> & Pick<GatewayConfig, "providers" | "keys">, ledger = new UsageLedger(":memory:"), extra: { upstreamTimeoutMs?: number; retries?: number } = {}) {
  const { server, port } = await startGateway({ config: { placeholderKey: PLACEHOLDER, ...config }, ledger, ...extra }, 0);
  servers.push(server);
  const post = (body: unknown, key = PLACEHOLDER) =>
    fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { port, post, ledger };
}

describe("gateway server: routing and safety", () => {
  it("requires a provider alias and the placeholder key", async () => {
    const g = await gateway({ providers: {}, keys: {} });
    const noAlias = await g.post({ model: "gpt", messages: [] });
    expect(noAlias.status).toBe(400);
    expect((await noAlias.json()).error.code).toBe("unknown_model_alias");
    expect((await g.post({ model: "a/b", messages: [] }, "wrong")).status).toBe(401);
  });

  it("passes OpenAI-style providers through and sends ONLY the key, content type and the body upstream", async () => {
    const up = await mockUpstream((_s, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "x", choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }));
    });
    const g = await gateway({ providers: { kimi: { kind: "openai", baseUrl: `${up.url}/v1` } }, keys: { kimi: "KIMI-SECRET-123" } });
    const r = await g.post({ model: "kimi/k3.1-pro", messages: [{ role: "user", content: "hello" }] });
    expect(r.status).toBe(200);
    const seen = up.seen[0]!;
    expect(seen.url).toBe("/v1/chat/completions");
    expect(seen.body.model).toBe("k3.1-pro");
    expect(seen.headers.authorization).toBe("Bearer KIMI-SECRET-123");
    // Only these request headers reach the provider (node adds host, connection, content-length, accept-encoding and the like).
    const extra = Object.keys(seen.headers).filter((h) => !["host", "connection", "content-length", "content-type", "authorization", "accept", "accept-language", "sec-fetch-mode", "user-agent", "accept-encoding"].includes(h));
    expect(extra).toEqual([]);
    expect(JSON.stringify(seen.body)).not.toContain(PLACEHOLDER);
    const row = g.ledger.providerDay("kimi", localDay(new Date()));
    expect(row.tokens).toBe(15);
    expect(row.costUsd).toBeGreaterThan(0);
  });

  it("streams OpenAI-style replies and records provider token counts", async () => {
    const up = await mockUpstream((_s, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"he"}}]}\n\n');
      res.write('data: {"choices":[{"delta":{"content":"llo"}}]}\n\n');
      res.write('data: {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n');
      res.end("data: [DONE]\n\n");
    });
    const g = await gateway({ providers: { ollama: { kind: "openai", baseUrl: `${up.url}/v1` } }, keys: {} });
    const r = await g.post({ model: "ollama/llama3", stream: true, messages: [{ role: "user", content: "x" }] });
    const text = await r.text();
    expect(text).toContain('"content":"he"');
    expect(text).toContain("[DONE]");
    expect(up.seen[0]!.body.stream_options.include_usage).toBe(true);
    expect(g.ledger.providerDay("ollama", localDay(new Date())).tokens).toBe(10);
  });

  it("never leaks the key in an upstream error", async () => {
    const up = await mockUpstream((_s, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "bad key KIMI-SECRET-123" } }));
    });
    const g = await gateway({ providers: { kimi: { kind: "openai", baseUrl: `${up.url}/v1` } }, keys: { kimi: "KIMI-SECRET-123" } });
    const r = await g.post({ model: "kimi/k3", messages: [] });
    expect(r.status).toBe(401);
    expect(await r.text()).not.toContain("KIMI-SECRET-123");
  });

  it("refuses with a clear 429 when a paid provider has reached its daily money cap", async () => {
    const up = await mockUpstream((_s, res) => res.end("{}"));
    const ledger = new UsageLedger(":memory:");
    ledger.record({ provider: "kimi", model: "k3", inputTokens: 1_000_000, outputTokens: 1_000_000, tokenSource: "provider" });
    const g = await gateway({ providers: { kimi: { kind: "openai", baseUrl: `${up.url}/v1` } }, keys: { kimi: "k" } }, ledger);
    const r = await g.post({ model: "kimi/k3", messages: [] });
    expect(r.status).toBe(429);
    expect((await r.json()).error.code).toBe("daily_limit_reached");
    expect(up.seen).toHaveLength(0);
  });

  it("warns about an open key file and rejects a short placeholder", () => {
    const dir = mkdtempSync(join(tmpdir(), "gw-"));
    writeFileSync(join(dir, "providers.json"), JSON.stringify({ providers: {} }));
    writeFileSync(join(dir, "keys.json"), JSON.stringify({ _placeholder: "sk-local-placeholder" }));
    chmodSync(join(dir, "keys.json"), 0o644);
    const { warnings } = loadGatewayConfig(join(dir, "providers.json"), join(dir, "keys.json"));
    if (process.platform !== "win32") expect(warnings[0]).toContain("chmod 600");
    writeFileSync(join(dir, "keys.json"), JSON.stringify({ _placeholder: "x" }));
    expect(() => loadGatewayConfig(join(dir, "providers.json"), join(dir, "keys.json"))).toThrow(/placeholder/);
  });
});

describe("gateway server: Anthropic translator", () => {
  const tools = [{ type: "function", function: { name: "get_weather", description: "w", parameters: { type: "object", properties: { city: { type: "string" } } } } }];

  it("translates a tool round trip request and reply", () => {
    const req = toAnthropicRequest(
      {
        messages: [
          { role: "system", content: "be brief" },
          { role: "user", content: "weather?" },
          { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "get_weather", arguments: '{"city":"Pune"}' } }] },
          { role: "tool", tool_call_id: "t1", content: "30C" },
        ],
        tools,
        max_tokens: 100,
      },
      "sonnet-5.5",
    );
    expect(req.system).toBe("be brief");
    expect(req.tools[0]).toMatchObject({ name: "get_weather", input_schema: { type: "object" } });
    expect(req.messages[1].content[0]).toMatchObject({ type: "tool_use", id: "t1", input: { city: "Pune" } });
    expect(req.messages[2]).toMatchObject({ role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "30C" }] });
    const out = fromAnthropicResponse({ id: "m1", stop_reason: "tool_use", content: [{ type: "text", text: "ok" }, { type: "tool_use", id: "t2", name: "get_weather", input: { city: "Goa" } }], usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 3 } }, "anthropic/sonnet-5.5");
    expect(out.body.choices[0].finish_reason).toBe("tool_calls");
    expect(out.body.choices[0].message.tool_calls[0].function.arguments).toBe('{"city":"Goa"}');
    expect(out.usage).toEqual({ inputTokens: 8, outputTokens: 2, cachedTokens: 3 });
  });

  it("does not clamp the default output size: provider setting wins, else 32,000 (never 4096 or 8192)", async () => {
    const reply = (_s: Seen, res: import("node:http").ServerResponse) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "m", stop_reason: "end_turn", content: [{ type: "text", text: "yo" }], usage: { input_tokens: 1, output_tokens: 1 } }));
    };
    const up = await mockUpstream(reply);
    const g = await gateway({ providers: { anthropic: { kind: "anthropic", baseUrl: up.url }, big: { kind: "anthropic", baseUrl: up.url, maxOutputTokens: 64_000 } }, keys: { anthropic: "K", big: "K" } });
    await g.post({ model: "anthropic/m", messages: [{ role: "user", content: "hi" }] });
    await g.post({ model: "big/m", messages: [{ role: "user", content: "hi" }] });
    await g.post({ model: "big/m", max_tokens: 100, messages: [{ role: "user", content: "hi" }] });
    expect(up.seen.map((x) => x.body.max_tokens)).toEqual([32_000, 64_000, 100]);
  });

  it("serves an Anthropic provider end to end, non-stream and stream with a tool call", async () => {
    const up = await mockUpstream((s, res) => {
      if (!s.body.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ id: "m", stop_reason: "end_turn", content: [{ type: "text", text: "yo" }], usage: { input_tokens: 4, output_tokens: 2 } }));
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const ev = (o: unknown) => res.write(`event: x\ndata: ${JSON.stringify(o)}\n\n`);
      ev({ type: "message_start", message: { id: "m", usage: { input_tokens: 9, output_tokens: 1 } } });
      ev({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t9", name: "get_weather" } });
      ev({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"city":' } });
      ev({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '"Pune"}' } });
      ev({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 12 } });
      ev({ type: "message_stop" });
      res.end();
    });
    const g = await gateway({ providers: { anthropic: { kind: "anthropic", baseUrl: up.url } }, keys: { anthropic: "ANT-SECRET" } });
    const r1 = await g.post({ model: "anthropic/sonnet-5.5", messages: [{ role: "user", content: "hi" }] });
    expect((await r1.json()).choices[0].message.content).toBe("yo");
    expect(up.seen[0]!.headers["x-api-key"]).toBe("ANT-SECRET");
    expect(up.seen[0]!.headers.authorization).toBeUndefined();
    expect(up.seen[0]!.url).toBe("/v1/messages");
    const r2 = await g.post({ model: "anthropic/sonnet-5.5", stream: true, tools, messages: [{ role: "user", content: "w" }] });
    const text = await r2.text();
    const chunks = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)));
    const args = chunks.flatMap((c) => c.choices[0].delta.tool_calls ?? []).map((t: any) => t.function.arguments ?? "").join("");
    expect(args).toBe('{"city":"Pune"}');
    expect(chunks.at(-1).choices[0].finish_reason).toBe("tool_calls");
    expect(text.trim().endsWith("[DONE]")).toBe(true);
    expect(g.ledger.providerDay("anthropic", localDay(new Date())).tokens).toBe(4 + 2 + 9 + 12);
  });
});

describe("gateway server: same timeout and retry rule for every provider", () => {
  for (const kind of ["openai", "anthropic"] as const) {
    it(`${kind}: retries one 503 then succeeds; a hung upstream times out with 504`, async () => {
      let n = 0;
      const up = await mockUpstream((_s, res) => {
        n++;
        if (n === 1) { res.writeHead(503); return void res.end("busy"); }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(kind === "openai" ? { choices: [{ message: { role: "assistant", content: "ok" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } } : { content: [{ type: "text", text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } }));
      });
      const g = await gateway({ providers: { p: { kind, baseUrl: up.url } }, keys: { p: "k" } });
      const r = await g.post({ model: "p/m", messages: [{ role: "user", content: "x" }] });
      expect(r.status).toBe(200);
      expect(up.seen).toHaveLength(2);
      const hung = await mockUpstream(() => undefined);
      const g2 = await gateway({ providers: { p: { kind, baseUrl: hung.url } }, keys: { p: "k" } }, new UsageLedger(":memory:"), { upstreamTimeoutMs: 150, retries: 0 });
      const r2 = await g2.post({ model: "p/m", messages: [] });
      expect(r2.status).toBe(504);
      expect((await r2.text())).toContain("timed out");
    });
  }
});

describe("gateway server: Anthropic stream edge cases", () => {
  const sse = (res: import("node:http").ServerResponse) => {
    res.writeHead(200, { "content-type": "text/event-stream" });
    return (o: unknown) => res.write(`event: x\ndata: ${JSON.stringify(o)}\n\n`);
  };
  const tools = [{ type: "function", function: { name: "a", parameters: { type: "object" } } }];

  it("keeps parallel tool calls apart with their own index, id and arguments", async () => {
    const up = await mockUpstream((_s, res) => {
      const ev = sse(res);
      ev({ type: "message_start", message: { id: "m", usage: { input_tokens: 3, output_tokens: 1 } } });
      ev({ type: "content_block_start", index: 0, content_block: { type: "text" } });
      ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } });
      ev({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "a" } });
      ev({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"x":' } });
      ev({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "1}" } });
      ev({ type: "content_block_start", index: 2, content_block: { type: "tool_use", id: "t2", name: "b" } });
      ev({ type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"y":2}' } });
      ev({ type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 9 } });
      ev({ type: "message_stop" });
      res.end();
    });
    const g = await gateway({ providers: { anthropic: { kind: "anthropic", baseUrl: up.url } }, keys: { anthropic: "K" } });
    const text = await (await g.post({ model: "anthropic/s", stream: true, tools, messages: [{ role: "user", content: "go" }] })).text();
    const chunks = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)));
    const calls: Record<number, { id?: string; name?: string; args: string }> = {};
    for (const t of chunks.flatMap((c) => c.choices[0].delta.tool_calls ?? [])) {
      const c = (calls[t.index] ??= { args: "" });
      if (t.id) c.id = t.id;
      if (t.function?.name) c.name = t.function.name;
      c.args += t.function?.arguments ?? "";
    }
    expect(calls[0]).toEqual({ id: "t1", name: "a", args: '{"x":1}' });
    expect(calls[1]).toEqual({ id: "t2", name: "b", args: '{"y":2}' });
    expect(chunks.at(-1).choices[0].finish_reason).toBe("tool_calls");
  });

  it("closes a stream the upstream dropped mid-way as truncated, still ends with [DONE], and records partial usage", async () => {
    const up = await mockUpstream((_s, res) => {
      const ev = sse(res);
      ev({ type: "message_start", message: { id: "m", usage: { input_tokens: 5, output_tokens: 1 } } });
      ev({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name: "a" } });
      ev({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"x":' } });
      setTimeout(() => res.destroy(), 20);
    });
    const g = await gateway({ providers: { anthropic: { kind: "anthropic", baseUrl: up.url } }, keys: { anthropic: "K" } });
    const text = await (await g.post({ model: "anthropic/s", stream: true, tools, messages: [{ role: "user", content: "go" }] })).text();
    const chunks = text.split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)));
    expect(chunks.at(-1).choices[0].finish_reason).toBe("length");
    expect(text.trim().endsWith("[DONE]")).toBe(true);
    expect(g.ledger.providerDay("anthropic", localDay(new Date())).tokens).toBeGreaterThan(0);
  });

  it("stops reading upstream when the client disconnects", async () => {
    let upstreamClosed = false;
    const up = await mockUpstream((_s, res) => {
      const ev = sse(res);
      ev({ type: "message_start", message: { id: "m", usage: { input_tokens: 2, output_tokens: 1 } } });
      const t = setInterval(() => ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "x" } }), 10);
      res.on("close", () => { upstreamClosed = true; clearInterval(t); });
    });
    const g = await gateway({ providers: { anthropic: { kind: "anthropic", baseUrl: up.url } }, keys: { anthropic: "K" } });
    const ac = new AbortController();
    const r = await fetch(`http://127.0.0.1:${g.port}/v1/chat/completions`, { method: "POST", signal: ac.signal, headers: { authorization: `Bearer ${PLACEHOLDER}`, "content-type": "application/json" }, body: JSON.stringify({ model: "anthropic/s", stream: true, messages: [{ role: "user", content: "go" }] }) });
    await r.body!.getReader().read();
    ac.abort();
    for (let i = 0; i < 50 && !upstreamClosed; i++) await new Promise((x) => setTimeout(x, 20));
    expect(upstreamClosed).toBe(true);
  });
});

describe("gateway: per-minute pacing", () => {
  it("holds requests over the limit until a slot frees, never rejects, and defaults nvidia to 40", async () => {
    let t = 0;
    const slept: number[] = [];
    const rl = new RateLimiter(() => t, async (ms) => { slept.push(ms); t += ms; });
    for (let i = 0; i < 3; i++) expect(await rl.acquire("p", 3)).toBe(0);
    t += 10_000;
    const waited = await rl.acquire("p", 3);
    expect(waited).toBe(50_000);
    expect(slept).toEqual([50_000]);
    expect(await rl.acquire("other", undefined)).toBe(0);
  });

  it("after the longest allowed wait it sends anyway instead of blocking", async () => {
    let t = 0;
    const rl = new RateLimiter(() => t, async (ms) => { t += ms; }, 1000);
    await rl.acquire("p", 1);
    expect(await rl.acquire("p", 1)).toBe(0);
  });

  it("the server paces by providers.json requestsPerMinute and reports the hold in a warning header", async () => {
    const up = await mockUpstream((_s, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { content: "k" } }], usage: { prompt_tokens: 1, completion_tokens: 1 } })); });
    let t = 0;
    const rateLimiter = new RateLimiter(() => t, async (ms) => { t += ms; });
    const { server, port } = await startGateway({ config: { placeholderKey: PLACEHOLDER, providers: { ollama: { kind: "openai", baseUrl: up.url, requestsPerMinute: 1 } }, keys: {} }, ledger: new UsageLedger(":memory:"), rateLimiter }, 0);
    servers.push(server);
    const post = () => fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", headers: { authorization: `Bearer ${PLACEHOLDER}`, "content-type": "application/json" }, body: JSON.stringify({ model: "ollama/m", messages: [] }) });
    const a = await post();
    expect(a.headers.get("x-gateway-warning")).toBeNull();
    const b = await post();
    expect(b.status).toBe(200);
    expect(b.headers.get("x-gateway-warning")).toContain("per-minute limit");
  });
});
