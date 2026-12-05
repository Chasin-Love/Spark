import { describe, expect, it } from "vitest";
import { classifyModelFailure, readProviderErrorDetail, readProviderRetryDelayMs } from "../src/model/failure-classifier.js";

// Spark: the provider's own error text must reach the retry/failed message. Invented bodies are TEST DATA.
function apiError(statusCode: number, responseBody: string) {
  return Object.assign(new Error("API call failed"), { name: "AI_APICallError", statusCode, responseBody });
}

describe("provider error detail in model failures", () => {
  it("Google-style array body: 429 keeps its retry rule and gains the provider text", () => {
    const body = JSON.stringify([{ error: { code: 429, message: "Quota exceeded for metric TEST DATA", status: "RESOURCE_EXHAUSTED" } }]);
    const f = classifyModelFailure(apiError(429, body));
    expect(f.retryable).toBe(true);
    expect(f.statusCode).toBe(429);
    expect(f.message).toContain("Provider rate limited the model request.");
    expect(f.message).toContain("Provider said: Quota exceeded for metric TEST DATA");
  });

  it("OpenAI-style object body on a 503 keeps retryable and gains the text", () => {
    const f = classifyModelFailure(apiError(503, JSON.stringify({ error: { message: "The model is overloaded TEST DATA" } })));
    expect(f.retryable).toBe(true);
    expect(f.message).toContain("Provider said: The model is overloaded TEST DATA");
  });

  it("400 stays not retryable and shows the reason", () => {
    const f = classifyModelFailure(apiError(400, JSON.stringify({ error: { message: "max_tokens is too large TEST DATA" } })));
    expect(f.retryable).toBe(false);
    expect(f.message).toContain("max_tokens is too large TEST DATA");
  });

  it("masks keys and tokens, and cuts long text", () => {
    const text = readProviderErrorDetail({ responseBody: JSON.stringify({ error: { message: "bad key AIzaSyA1234567890123456789012345 and Bearer abcdefghijklmnop at https://x/y?key=SECRETVALUE&a=1 " + "z".repeat(500) } }) });
    expect(text).toBeDefined();
    expect(text).not.toContain("AIzaSyA1234567890123456789012345");
    expect(text).not.toContain("abcdefghijklmnop");
    expect(text).not.toContain("SECRETVALUE");
    expect(text!.length).toBeLessThanOrEqual(303);
  });

  it("no body means the old message, unchanged", () => {
    const f = classifyModelFailure(Object.assign(new Error("x"), { name: "AI_APICallError", statusCode: 500 }));
    expect(f.message).toBe("Provider returned a server error.");
    expect(f.retryable).toBe(true);
  });
});

// Spark item 19. Invented bodies are TEST DATA, shaped like Gemini's OpenAI-compatible 429.
describe("Gemini 429: provider wait time", () => {
  const geminiBody = JSON.stringify([
    {
      error: {
        code: 429,
        message: "You exceeded your current quota. Please retry in 34.5s. TEST DATA",
        status: "RESOURCE_EXHAUSTED",
        details: [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "34s" }],
      },
    },
  ]);
  const err = () =>
    Object.assign(new Error("Too Many Requests"), { name: "AI_APICallError", statusCode: 429, responseBody: geminiBody });

  it("uses Google's retryDelay when there is no Retry-After header", () => {
    const f = classifyModelFailure(err());
    expect(f.retryable).toBe(true);
    expect(f.retryAfterMs).toBe(34000);
    expect(f.message).toContain("Provider said: You exceeded your current quota");
  });

  it("a real Retry-After header still wins", () => {
    const f = classifyModelFailure(Object.assign(err(), { responseHeaders: { "retry-after": "7" } }));
    expect(f.retryAfterMs).toBe(7000);
  });

  it("reads the wait from the text alone, and caps at 5 minutes", () => {
    expect(readProviderRetryDelayMs({ responseBody: JSON.stringify({ error: { message: "Please retry in 2.5s" } }) })).toBe(2500);
    expect(readProviderRetryDelayMs({ responseBody: JSON.stringify([{ error: { details: [{ retryDelay: "9999s" }] } }]) })).toBe(300000);
    expect(readProviderRetryDelayMs({ responseBody: "nothing here" })).toBeUndefined();
  });
});
