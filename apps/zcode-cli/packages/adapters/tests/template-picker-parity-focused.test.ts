import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { orderProviderTemplatesForPicker } from "../../../../../packages/ui/src/settings/model-provider-section/providerTemplateOrder.ts";

// R5 close-out (reminder list): the provider template picker gave the vendor's own
// templates a leading branded group ("Zhipu") ahead of an "Other" group with all
// ~30 BYOK/third-party templates, and the packaged catalog lists the vendor's four
// templates first of 34. Parity steering (user, 27 Nov 10:06 IST): better UI
// placement only for the vendor's own models is favouritism to neutralize.

const here = dirname(fileURLToPath(import.meta.url));
const pickerSrc = readFileSync(
  join(here, "../../../../../packages/ui/src/settings/model-provider-section/ProviderTemplatePicker.tsx"),
  "utf8",
);
const enLocaleSrc = readFileSync(
  join(here, "../../../../../packages/ui/src/i18n/locales/en-US.ts"),
  "utf8",
);
const zhLocaleSrc = readFileSync(
  join(here, "../../../../../packages/ui/src/i18n/locales/zh-CN.ts"),
  "utf8",
);

describe("R5 template picker parity", () => {
  it("ordering helper sorts every template alphabetically by display name, ignoring vendor identity", () => {
    const input = [
      { templateId: "zai-api" },
      { templateId: "bigmodel-api" },
      { templateId: "anthropic" },
      { templateId: "openai" },
    ];
    const names: Record<string, string> = {
      "zai-api": "Z.ai",
      "bigmodel-api": "BigModel",
      anthropic: "Anthropic",
      openai: "OpenAI",
    };
    const ordered = orderProviderTemplatesForPicker(input, (t) => names[t.templateId]);
    expect(ordered.map((t) => t.templateId)).toEqual([
      "anthropic",
      "bigmodel-api",
      "openai",
      "zai-api",
    ]);
    // Input array is not mutated.
    expect(input[0].templateId).toBe("zai-api");
  });

  it("the picker presents one neutral group: no vendor-id hoist, no branded leading section", () => {
    expect(pickerSrc).not.toContain("OFFICIAL_PROVIDER_TEMPLATE_IDS");
    expect(pickerSrc).not.toContain('"zhipu"');
    expect(pickerSrc).toContain("orderProviderTemplatesForPicker");
  });

  it("locales carry the neutral single-group label", () => {
    expect(enLocaleSrc).toContain("settings.modelProvider.templateGroup.all");
    expect(zhLocaleSrc).toContain("settings.modelProvider.templateGroup.all");
  });
});
