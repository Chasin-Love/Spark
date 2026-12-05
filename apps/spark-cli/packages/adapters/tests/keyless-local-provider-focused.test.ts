import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  importLegacyCliPersonalProviderConfig,
  readLegacyCliPersonalProviderConfig,
} from "../../bootstrap/src/app/legacy-cli-personal-provider-config-importer.ts";
import {
  apiKeyAccessDataSchema,
  completeApiKeyAccessDataSchema,
} from "../../../../../packages/provider/src/config/provider-data-schema.ts";

// R2 close-out (reminder list): legacy migration refuses keyless local providers
// (Ollama-style, apiKeyRequired:false). Local-model parity steering (user, 27 Nov
// 10:06 IST) makes local models a first-class parity class, so this was reviewed for
// a neutrality fix. This suite pins the exact current behaviour in BOTH trees and
// records why the private copy accepts upstream scope instead of patching the
// importer: the new chain has no keyless provider shape at all, so importing one
// would produce a config the Registry can never complete or execute.

describe("keyless local provider migration (R2)", () => {
  it("the new complete Provider shape cannot express a keyless provider", () => {
    expect(completeApiKeyAccessDataSchema.safeParse({ type: "api-key" }).success).toBe(false);
    expect(completeApiKeyAccessDataSchema.safeParse({ type: "api-key", apiKey: "" }).success).toBe(false);
    expect(completeApiKeyAccessDataSchema.safeParse({ type: "api-key", apiKey: "   " }).success).toBe(false);
    expect(completeApiKeyAccessDataSchema.safeParse({ type: "api-key", apiKey: "x" }).success).toBe(true);
  });

  it("the sparse overlay layer tolerates an absent key, so storage is not the blocker", () => {
    expect(apiKeyAccessDataSchema.safeParse({ type: "api-key" }).success).toBe(true);
    expect(apiKeyAccessDataSchema.safeParse({ type: "api-key", apiKey: null }).success).toBe(true);
  });

  it("CLI legacy importer throws on apiKeyRequired:false (Ollama-style endpoint)", () => {
    expect(() =>
      importLegacyCliPersonalProviderConfig({
        input: {
          provider: {
            local: {
              kind: "openai-compatible",
              options: { apiKeyRequired: false, baseURL: "http://127.0.0.1:11434/v1" },
              models: { "model-a": {} },
            },
          },
        },
      }),
    ).toThrow(/local/);
  });

  it("one keyless provider blocks migration of the whole legacy file (all-or-nothing)", async () => {
    const dir = await mkdtemp(join(tmpdir(), "keyless-r2-"));
    const filePath = join(dir, "config.json");
    await writeFile(
      filePath,
      JSON.stringify({
        provider: {
          "my-byok": {
            kind: "openai-compatible",
            options: { apiKey: "sk-live", baseURL: "https://api.example.com/v1" },
            models: { "model-a": {} },
          },
          local: {
            kind: "openai-compatible",
            options: { apiKeyRequired: false, baseURL: "http://127.0.0.1:11434/v1" },
            models: { "model-a": {} },
          },
        },
      }),
    );
    // Not migrated at all: even the valid keyed sibling stays on the legacy chain,
    // so a future version with a formal keyless type can retry the whole file.
    expect(await readLegacyCliPersonalProviderConfig({ filePath })).toBeNull();
  });

  it("the same keyed provider migrates cleanly when no keyless provider is present", async () => {
    const dir = await mkdtemp(join(tmpdir(), "keyless-r2-"));
    const filePath = join(dir, "config.json");
    await writeFile(
      filePath,
      JSON.stringify({
        provider: {
          "my-byok": {
            kind: "openai-compatible",
            options: { apiKey: "sk-live", baseURL: "https://api.example.com/v1" },
            models: { "model-a": {} },
          },
        },
      }),
    );
    const update = await readLegacyCliPersonalProviderConfig({ filePath });
    expect(update).not.toBeNull();
    expect(update!.providers.keys()).toEqual(["my-byok"]);
  });
});
