import { describe, expect, it } from "vitest";
import {
  mapModelProviderApiFormatToKind,
  resolveModelProviderApiFormat,
  resolveModelProviderDefaultKind,
} from "../../../../../packages/services/src/model-provider/legacyModelProviderSerialized.ts";

// R3 close-out (reminder list): for legacy providers whose endpoints declare several
// protocol paths without an explicit defaultKind/apiFormat, the two resolvers must not
// disagree. Upstream documents (todo-76, the official doc on API Schema selection principles for templates) that
// Anthropic Messages is preferred where supported; resolveModelProviderApiFormat
// follows it. Neutrality steering (user, 27 Nov 10:06 IST): no resolver may silently
// prefer one vendor/protocol family over another by an undocumented order — and an
// order that prefers "openai-compatible" first is the protocol family the vendor's
// own endpoints speak, so the undocumented defaultKind order is the suspicious side.

const ambiguous = {
  endpoints: {
    paths: {
      anthropic: "/v1/messages",
      openai: "/responses",
      "openai-compatible": "/chat/completions",
    },
  },
} as const;

describe("R3 default-kind vs api-format consistency", () => {
  it("ambiguous multi-protocol provider: kind and api format resolve to the same protocol", () => {
    const kind = resolveModelProviderDefaultKind(ambiguous);
    const apiFormat = resolveModelProviderApiFormat(ambiguous);
    expect(mapModelProviderApiFormatToKind(apiFormat)).toBe(kind);
  });

  it("ambiguous provider follows the documented upstream policy: Anthropic Messages first (todo-76)", () => {
    expect(resolveModelProviderApiFormat(ambiguous)).toBe("anthropic-messages");
    expect(resolveModelProviderDefaultKind(ambiguous)).toBe("anthropic");
  });

  it("an explicit defaultKind always wins", () => {
    expect(
      resolveModelProviderDefaultKind({ ...ambiguous, defaultKind: "openai-compatible" }),
    ).toBe("openai-compatible");
  });

  it("an explicit apiFormat always wins", () => {
    expect(resolveModelProviderApiFormat({ ...ambiguous, apiFormat: "openai-responses" })).toBe(
      "openai-responses",
    );
  });

  it("single-protocol providers are unaffected in every family", () => {
    const anthropicOnly = { endpoints: { paths: { anthropic: "/v1/messages" } } } as const;
    const openaiOnly = { endpoints: { paths: { openai: "/responses" } } } as const;
    const compatOnly = { endpoints: { paths: { "openai-compatible": "/chat/completions" } } } as const;
    expect(resolveModelProviderDefaultKind(anthropicOnly)).toBe("anthropic");
    expect(resolveModelProviderApiFormat(anthropicOnly)).toBe("anthropic-messages");
    expect(resolveModelProviderDefaultKind(openaiOnly)).toBe("openai");
    expect(resolveModelProviderApiFormat(openaiOnly)).toBe("openai-responses");
    expect(resolveModelProviderDefaultKind(compatOnly)).toBe("openai-compatible");
    expect(resolveModelProviderApiFormat(compatOnly)).toBe("openai-chat-completions");
  });
});
