import { describe, expect, it } from "vitest";
import {
  migrateLegacyModelProviderConfig,
  type ModelProviderConfig,
} from "../../../../../packages/services/src/model-provider/legacyModelProviderSerialized.ts";

// Neutrality criterion (user steering, 27 Nov 10:01 IST): this private copy must not
// silently favour any vendor. An ambiguous legacy provider config (multiple protocol
// endpoints, no explicit apiFormat) must be flagged for explicit choice instead of
// being quietly defaulted to one vendor's protocol.

const base = {
  id: "legacy-mixed",
  name: "Legacy Mixed",
  endpoints: { anthropic: "https://api.anthropic.com", openai: "https://api.openai.com" },
  apiKey: "synthetic-key",
  models: ["model-a"],
  createdAt: 1,
  updatedAt: 2,
};

describe("vendor neutrality in legacy provider migration", () => {
  it("flags an ambiguous multi-protocol legacy provider instead of silently defaulting to one vendor", () => {
    const migrated: ModelProviderConfig & { migrationReview?: string } =
      migrateLegacyModelProviderConfig(base as never) as ModelProviderConfig & {
        migrationReview?: string;
      };
    // Neutral handling: no silent default kind, explicit review flag.
    expect(migrated.defaultKind).toBeUndefined();
    expect(migrated.migrationReview).toBe("ambiguous-protocol-choice-required");
    // Both declared protocols survive migration; nothing is dropped to hide the ambiguity.
    expect(migrated.endpoints.paths?.anthropic).toBeDefined();
    expect(
      migrated.endpoints.paths?.["openai-compatible"] ?? migrated.endpoints.paths?.openai,
    ).toBeDefined();
  });

  it("gives migrated models of an ambiguous provider no vendor default kind", () => {
    const migrated = migrateLegacyModelProviderConfig(base as never);
    for (const model of migrated.models) {
      if (typeof model === "object" && model !== null) {
        expect(model.defaultKind).toBeUndefined();
      }
    }
  });

  it("keeps a single-protocol openai-only legacy provider unflagged and working", () => {
    const migrated = migrateLegacyModelProviderConfig({
      ...base,
      id: "legacy-openai-only",
      endpoints: { anthropic: "", openai: "https://api.openai.com" },
    } as never);
    expect((migrated as { migrationReview?: string }).migrationReview).toBeUndefined();
    expect(migrated.defaultKind).toBe("openai-compatible");
  });

  it("honours an explicit apiFormat without any neutrality flag", () => {
    const migrated = migrateLegacyModelProviderConfig({
      ...base,
      id: "legacy-explicit",
      apiFormat: "openai-chat-completions",
    } as never);
    expect((migrated as { migrationReview?: string }).migrationReview).toBeUndefined();
    expect(migrated.defaultKind).toBe("openai-compatible");
  });
});
