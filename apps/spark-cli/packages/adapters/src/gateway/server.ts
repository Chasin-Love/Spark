// Private local gateway: Spark talks OpenAI chat-completions to 127.0.0.1; this forwards to the
// provider named by the model alias ("<provider>/<model>"). Keys live in an owner-only file and are
// never logged or sent back. Upstream requests carry only the model name, the user's content and the key.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { DEFAULT_RPM, RateLimiter } from "./ratelimit.js";
import { AnthropicStreamTranslator, fromAnthropicResponse, toAnthropicRequest, type Usage } from "./anthropic.js";
import { checkCaps, DEFAULT_CAPS, type CapConfig } from "./caps.js";
import { localDay, type UsageLedger } from "./ledger.js";

type Json = Record<string, any>;

export interface GatewayProvider {
  readonly kind: "openai" | "anthropic";
  readonly baseUrl: string;
  /** Aliases listed by GET /v1/models, without the "<provider>/" prefix. */
  readonly models?: readonly string[];
  /** Pace requests to this many per minute (held, never rejected). nvidia defaults to 40; others are unpaced unless set. */
  readonly requestsPerMinute?: number;
  /** Output tokens to ask for when the client sends none (Anthropic requires one). Set it to the model's own maximum; default is the gateway's generous 32,000. */
  readonly maxOutputTokens?: number;
}

export interface GatewayConfig {
  readonly port?: number;
  readonly placeholderKey: string;
  readonly providers: Readonly<Record<string, GatewayProvider>>;
  readonly keys: Readonly<Record<string, string>>;
}

/** providers.json holds endpoints (no secrets); keys.json holds {"_placeholder": "...", "<provider>": "<key>"}. */
export function loadGatewayConfig(providersFile: string, keysFile: string): { config: GatewayConfig; warnings: string[] } {
  const warnings: string[] = [];
  if (!existsSync(providersFile)) throw new Error(`Gateway providers file not found: ${providersFile}`);
  if (!existsSync(keysFile)) throw new Error(`Gateway key file not found: ${keysFile}`);
  if (process.platform !== "win32") {
    const mode = statSync(keysFile).mode & 0o777;
    if ((mode & 0o077) !== 0) warnings.push(`Key file ${keysFile} is readable by other users (mode ${mode.toString(8)}). Run chmod 600 on it.`);
  }
  const p = JSON.parse(readFileSync(providersFile, "utf8")) as Json;
  const k = JSON.parse(readFileSync(keysFile, "utf8")) as Json;
  const { _placeholder, ...keys } = k;
  if (typeof _placeholder !== "string" || _placeholder.length < 8) throw new Error('keys file needs a "_placeholder" of at least 8 characters');
  return {
    config: { ...(p.port ? { port: Number(p.port) } : {}), placeholderKey: _placeholder, providers: p.providers ?? {}, keys: keys as Record<string, string> },
    warnings,
  };
}

export interface GatewayOptions {
  readonly config: GatewayConfig;
  readonly ledger: UsageLedger;
  readonly caps?: CapConfig;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly maxBodyBytes?: number;
  /** Same for every provider. Default 120000 ms. */
  readonly upstreamTimeoutMs?: number;
  /** Same for every provider: retries after 429/500/502/503/504 before any reply bytes are sent. Default 1. */
  readonly retries?: number;
  readonly rateLimiter?: RateLimiter;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { message, type: status === 429 ? "rate_limit_error" : "invalid_request_error", code } }));
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

async function readBody(req: IncomingMessage, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw Object.assign(new Error("Request body too large"), { status: 413 });
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

export function createGatewayServer(options: GatewayOptions): Server {
  const { config, ledger } = options;
  const caps = options.caps ?? DEFAULT_CAPS;
  const doFetch = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date());
  const limit = options.maxBodyBytes ?? 32 * 1024 * 1024;
  const limiter = options.rateLimiter ?? new RateLimiter();
  const timeoutMs = options.upstreamTimeoutMs ?? 120_000;
  const retries = options.retries ?? 1;

  const record = (provider: string, model: string, usage: Usage | undefined, requestText: string, outText: string) => {
    try {
      ledger.record({
        provider,
        model,
        inputTokens: usage ? usage.inputTokens : estimateTokens(requestText),
        outputTokens: usage ? usage.outputTokens : estimateTokens(outText),
        cachedTokens: usage?.cachedTokens ?? 0,
        tokenSource: usage ? "provider" : "estimated",
        at: now(),
      });
    } catch {
      // the ledger never breaks a reply
    }
  };

  const redact = (text: string, key: string): string => (key ? text.split(key).join("[redacted]") : text);

  async function handleChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body: Json;
    try {
      body = JSON.parse(await readBody(req, limit));
    } catch (e) {
      const status = (e as { status?: number }).status ?? 400;
      return sendError(res, status, status === 413 ? "body_too_large" : "bad_json", status === 413 ? "Request body too large." : "Request body is not valid JSON.");
    }
    const alias = String(body.model ?? "");
    const slash = alias.indexOf("/");
    const providerName = slash > 0 ? alias.slice(0, slash) : "";
    const upstreamModel = slash > 0 ? alias.slice(slash + 1) : "";
    const provider = providerName ? config.providers[providerName] : undefined;
    if (!provider || !upstreamModel) {
      return sendError(res, 400, "unknown_model_alias", `Model "${alias}" has no provider alias. Use "<provider>/<model>" with one of: ${Object.keys(config.providers).join(", ") || "(none configured)"}.`);
    }
    const key = config.keys[providerName] ?? "";
    if (!key && providerName !== "ollama" && !provider.baseUrl.startsWith("http://127.0.0.1") && !provider.baseUrl.startsWith("http://localhost")) {
      return sendError(res, 400, "missing_key", `No key stored for provider "${providerName}".`);
    }
    const decision = checkCaps(ledger, providerName, localDay(now()), body.max_tokens ?? body.max_completion_tokens, caps);
    if (!decision.allowed) return sendError(res, 429, "daily_limit_reached", decision.message ?? "Daily limit reached.");
    if (decision.message) res.setHeader("x-gateway-warning", decision.message.replace(/[^\x20-\x7e]/g, " "));
    const held = await limiter.acquire(providerName, provider.requestsPerMinute ?? DEFAULT_RPM[providerName]);
    if (held > 0) res.setHeader("x-gateway-warning", `${decision.message ? decision.message.replace(/[^\x20-\x7e]/g, " ") + " " : ""}Held ${Math.ceil(held / 1000)}s to stay under the ${providerName} per-minute limit.`);
    const requestText = JSON.stringify(body.messages ?? "");
    const stream = body.stream === true;
    const base = provider.baseUrl.replace(/\/+$/, "");

    let url: string;
    let headers: Record<string, string>;
    let payload: Json;
    if (provider.kind === "anthropic") {
      url = `${base}/v1/messages`;
      headers = { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" };
      payload = toAnthropicRequest(body, upstreamModel);
      if (!body.max_tokens && !body.max_completion_tokens) payload.max_tokens = provider.maxOutputTokens ?? decision.maxOutputTokens;
    } else {
      url = `${base}/chat/completions`;
      headers = { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) };
      payload = { ...body, model: upstreamModel };
      if (stream) payload.stream_options = { ...(body.stream_options ?? {}), include_usage: true };
    }

    let upstream: Response | undefined;
    let lastError = "";
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        upstream = await doFetch(url, { method: "POST", headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs) });
        if (upstream.ok || ![429, 500, 502, 503, 504].includes(upstream.status) || attempt === retries) break;
        await upstream.arrayBuffer().catch(() => undefined);
      } catch (e) {
        upstream = undefined;
        lastError = (e as Error).name === "TimeoutError" ? `timed out after ${timeoutMs} ms` : (e as Error).message;
        if (attempt === retries) break;
      }
    }
    if (!upstream) return sendError(res, 504, "upstream_unreachable", redact(`Could not reach ${providerName}: ${lastError}`, key));

    if (!upstream.ok) {
      const text = redact(await upstream.text(), key);
      res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json" });
      return void res.end(text);
    }

    if (!stream) {
      const text = await upstream.text();
      let json: Json;
      try {
        json = JSON.parse(text);
      } catch {
        return sendError(res, 502, "bad_upstream_reply", `${providerName} returned a reply that is not JSON.`);
      }
      if (provider.kind === "anthropic") {
        const out = fromAnthropicResponse(json, alias);
        record(providerName, upstreamModel, out.usage, requestText, "");
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify(out.body));
      }
      const u = json.usage;
      const usage: Usage | undefined = u
        ? { inputTokens: Number(u.prompt_tokens ?? 0), outputTokens: Number(u.completion_tokens ?? 0), cachedTokens: Number(u.prompt_tokens_details?.cached_tokens ?? 0) }
        : undefined;
      record(providerName, upstreamModel, usage, requestText, JSON.stringify(json.choices ?? ""));
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(text);
    }

    // Streaming
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const reader = upstream.body?.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    let outText = "";
    let usage: Usage | undefined;
    const translator = provider.kind === "anthropic" ? new AnthropicStreamTranslator(alias) : undefined;
    const handleLine = (line: string): void => {
      if (!line.startsWith("data:")) {
        if (!translator && line.trim() === "") res.write("\n");
        return;
      }
      const data = line.slice(5).trim();
      if (translator) {
        try {
          const ev = JSON.parse(data) as Json;
          for (const chunk of translator.handle(ev)) {
            outText += chunk.choices?.[0]?.delta?.content ?? "";
            res.write(`data: ${JSON.stringify(chunk)}\n\n`);
          }
        } catch {
          // ignore malformed event
        }
        return;
      }
      if (data !== "[DONE]") {
        try {
          const j = JSON.parse(data) as Json;
          outText += j.choices?.[0]?.delta?.content ?? "";
          if (j.usage) usage = { inputTokens: Number(j.usage.prompt_tokens ?? 0), outputTokens: Number(j.usage.completion_tokens ?? 0), cachedTokens: Number(j.usage.prompt_tokens_details?.cached_tokens ?? 0) };
        } catch {
          // pass through untouched
        }
      }
      res.write(`${line}\n`);
    };
    let clientGone = false;
    res.on("close", () => {
      clientGone = true;
      void reader?.cancel().catch(() => undefined);
    });
    try {
      while (reader && !clientGone) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          handleLine(buf.slice(0, nl).replace(/\r$/, ""));
          buf = buf.slice(nl + 1);
        }
      }
      if (buf) handleLine(buf);
    } catch {
      // mid-stream disconnect: close what we have
    }
    if (translator) {
      if (!clientGone) for (const chunk of translator.flush()) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      usage = translator.usage.inputTokens || translator.usage.outputTokens ? translator.usage : undefined;
      res.write("data: [DONE]\n\n");
    }
    record(providerName, upstreamModel, usage, requestText, outText);
    res.end();
  }

  return createServer((req, res) => {
    void (async () => {
      try {
        if (!LOOPBACK.has(req.socket.remoteAddress ?? "")) return sendError(res, 403, "not_local", "This gateway only answers on this machine.");
        const auth = String(req.headers.authorization ?? "");
        if (!auth.startsWith("Bearer ") || !safeEqual(auth.slice(7), config.placeholderKey)) {
          return sendError(res, 401, "bad_gateway_key", "Wrong or missing gateway key.");
        }
        const path = (req.url ?? "").split("?")[0];
        if (req.method === "GET" && path === "/v1/models") {
          const data = Object.entries(config.providers).flatMap(([name, p]) => (p.models ?? []).map((m) => ({ id: `${name}/${m}`, object: "model", owned_by: name })));
          res.writeHead(200, { "content-type": "application/json" });
          return void res.end(JSON.stringify({ object: "list", data }));
        }
        if (req.method === "POST" && path === "/v1/chat/completions") return await handleChat(req, res);
        return sendError(res, 404, "not_found", "Unknown path.");
      } catch (e) {
        sendError(res, 500, "gateway_error", "Gateway error.");
        void e;
      }
    })();
  });
}

/** Starts on 127.0.0.1 only. */
export function startGateway(options: GatewayOptions, port = options.config.port ?? 0): Promise<{ server: Server; port: number }> {
  const server = createGatewayServer(options);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      resolve({ server, port: typeof addr === "object" && addr ? addr.port : port });
    });
  });
}
