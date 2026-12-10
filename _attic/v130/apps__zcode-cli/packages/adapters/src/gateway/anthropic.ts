// Translator: OpenAI chat-completions shape <-> Anthropic Messages shape. Pure functions, no network.

type Json = Record<string, any>;

const FINISH: Record<string, string> = {
  end_turn: "stop",
  stop_sequence: "stop",
  max_tokens: "length",
  tool_use: "tool_calls",
  refusal: "content_filter",
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((p: Json) => (p?.type === "text" ? String(p.text ?? "") : "")).join("");
  }
  return "";
}

function toAnthropicContent(content: unknown): any {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((p: Json) => {
    if (p?.type === "image_url") {
      const url = String(p.image_url?.url ?? "");
      const m = /^data:([^;]+);base64,(.*)$/s.exec(url);
      if (m) return { type: "image", source: { type: "base64", media_type: m[1], data: m[2] } };
      return { type: "image", source: { type: "url", url } };
    }
    return { type: "text", text: String(p?.text ?? "") };
  });
}

/** OpenAI request body -> Anthropic /v1/messages body. `model` is the upstream model name. */
export function toAnthropicRequest(body: Json, model: string): Json {
  const system: string[] = [];
  const messages: Json[] = [];
  const pushUser = (blocks: any[]) => {
    const last = messages[messages.length - 1];
    if (last && last.role === "user" && Array.isArray(last.content)) last.content.push(...blocks);
    else messages.push({ role: "user", content: blocks });
  };
  for (const m of (body.messages ?? []) as Json[]) {
    if (m.role === "system" || m.role === "developer") {
      system.push(textOf(m.content));
    } else if (m.role === "tool") {
      pushUser([{ type: "tool_result", tool_use_id: m.tool_call_id, content: textOf(m.content) }]);
    } else if (m.role === "assistant") {
      const blocks: Json[] = [];
      const t = textOf(m.content);
      if (t) blocks.push({ type: "text", text: t });
      for (const c of (m.tool_calls ?? []) as Json[]) {
        let input: unknown = {};
        try {
          input = JSON.parse(c.function?.arguments || "{}");
        } catch {
          input = {};
        }
        blocks.push({ type: "tool_use", id: c.id, name: c.function?.name, input });
      }
      messages.push({ role: "assistant", content: blocks.length ? blocks : "" });
    } else {
      const content = toAnthropicContent(m.content);
      pushUser(Array.isArray(content) ? content : [{ type: "text", text: content }]);
    }
  }
  const out: Json = {
    model,
    max_tokens: body.max_completion_tokens ?? body.max_tokens ?? 32_000,
    messages,
  };
  if (system.length) out.system = system.join("\n\n");
  if (body.temperature !== undefined) out.temperature = body.temperature;
  if (body.top_p !== undefined) out.top_p = body.top_p;
  if (body.stop !== undefined) out.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  if (body.stream) out.stream = true;
  if (Array.isArray(body.tools) && body.tools.length) {
    out.tools = body.tools.map((t: Json) => ({
      name: t.function?.name,
      description: t.function?.description ?? "",
      input_schema: t.function?.parameters ?? { type: "object", properties: {} },
    }));
  }
  const tc = body.tool_choice;
  if (tc === "auto") out.tool_choice = { type: "auto" };
  else if (tc === "required") out.tool_choice = { type: "any" };
  else if (tc === "none") delete out.tools;
  else if (tc && typeof tc === "object" && tc.function?.name) out.tool_choice = { type: "tool", name: tc.function.name };
  return out;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

/** Anthropic non-stream response -> OpenAI chat.completion. */
export function fromAnthropicResponse(res: Json, aliasModel: string): { body: Json; usage: Usage } {
  let text = "";
  const toolCalls: Json[] = [];
  for (const b of (res.content ?? []) as Json[]) {
    if (b.type === "text") text += b.text ?? "";
    else if (b.type === "tool_use") {
      toolCalls.push({ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } });
    }
  }
  const u = res.usage ?? {};
  const cached = Number(u.cache_read_input_tokens ?? 0);
  const input = Number(u.input_tokens ?? 0) + cached;
  const output = Number(u.output_tokens ?? 0);
  const message: Json = { role: "assistant", content: text || (toolCalls.length ? null : "") };
  if (toolCalls.length) message.tool_calls = toolCalls;
  return {
    body: {
      id: res.id ?? "chatcmpl-local",
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: aliasModel,
      choices: [{ index: 0, message, finish_reason: FINISH[res.stop_reason] ?? "stop" }],
      usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output },
    },
    usage: { inputTokens: input, outputTokens: output, cachedTokens: cached },
  };
}

/** Incremental SSE translator: feed Anthropic events, get OpenAI chunk objects back ("[DONE]" is added by the caller). */
export class AnthropicStreamTranslator {
  private id = "chatcmpl-local";
  private toolIndex = new Map<number, number>();
  private nextTool = 0;
  private finish: string | null = null;
  private stopped = false;
  readonly usage: Usage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

  constructor(private readonly aliasModel: string) {}

  private chunk(delta: Json, finish: string | null = null): Json {
    return {
      id: this.id,
      object: "chat.completion.chunk",
      created: Math.floor(Date.now() / 1000),
      model: this.aliasModel,
      choices: [{ index: 0, delta, finish_reason: finish }],
    };
  }

  handle(event: Json): Json[] {
    switch (event.type) {
      case "message_start": {
        this.id = event.message?.id ?? this.id;
        const u = event.message?.usage ?? {};
        const cached = Number(u.cache_read_input_tokens ?? 0);
        this.usage.cachedTokens = cached;
        this.usage.inputTokens = Number(u.input_tokens ?? 0) + cached;
        this.usage.outputTokens = Number(u.output_tokens ?? 0);
        return [this.chunk({ role: "assistant", content: "" })];
      }
      case "content_block_start": {
        const b = event.content_block ?? {};
        if (b.type === "tool_use") {
          const idx = this.nextTool++;
          this.toolIndex.set(event.index, idx);
          return [this.chunk({ tool_calls: [{ index: idx, id: b.id, type: "function", function: { name: b.name, arguments: "" } }] })];
        }
        return [];
      }
      case "content_block_delta": {
        const d = event.delta ?? {};
        if (d.type === "text_delta") return [this.chunk({ content: d.text ?? "" })];
        if (d.type === "input_json_delta") {
          const idx = this.toolIndex.get(event.index) ?? 0;
          return [this.chunk({ tool_calls: [{ index: idx, function: { arguments: d.partial_json ?? "" } }] })];
        }
        return [];
      }
      case "message_delta": {
        if (event.delta?.stop_reason) this.finish = FINISH[event.delta.stop_reason] ?? "stop";
        if (event.usage?.output_tokens !== undefined) this.usage.outputTokens = Number(event.usage.output_tokens);
        return [];
      }
      case "message_stop":
        this.stopped = true;
        return [this.chunk({}, this.finish ?? "stop")];
      default:
        return [];
    }
  }

  /** Upstream ended without message_stop (dropped connection): close the choice as truncated so clients do not hang or trust half a tool call. */
  flush(): Json[] {
    if (this.stopped) return [];
    this.stopped = true;
    return [this.chunk({}, "length")];
  }
}
