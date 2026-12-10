import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { mergeProviderItemsNeutrally } from "../src/settings/model-provider-section/providerListOrder.js";
import { useModelProviderNavigation } from "../src/settings/model-provider-section/useModelProviderNavigation.js";
import { PRESET_PROVIDER_SPECS } from "../src/settings/model-provider-section/constants.js";

const L = (label: string) => ({ label });

describe("neutral provider list order", () => {
  it("keeps the user's custom order and puts vendor rows at their alphabetical spot", () => {
    const out = mergeProviderItemsNeutrally([L("Z.ai"), L("BigModel")], [L("Ollama"), L("Kimi"), L("OpenAI")]);
    expect(out.map((i) => i.label)).toEqual(["BigModel", "Ollama", "Kimi", "OpenAI", "Z.ai"]);
  });
  it("never gives the vendor rows a fixed first slot when an earlier name exists", () => {
    const out = mergeProviderItemsNeutrally([L("Z.ai"), L("BigModel")], [L("Anthropic"), L("Kimi")]);
    expect(out[0]?.label).toBe("Anthropic");
  });
  it("works with no custom providers", () => {
    expect(mergeProviderItemsNeutrally([L("Z.ai"), L("BigModel")], []).map((i) => i.label)).toEqual(["BigModel", "Z.ai"]);
  });
});

// TEST DATA: made-up custom providers, real hook and real preset specs.
describe("settings navigation builds ONE group (TEST DATA providers)", () => {
  it("has a single group, no 'Custom providers' title, both vendor rows listed", () => {
    let groups: any[] = [];
    const custom = (id: string, name: string) =>
      ({ providerId: id, providerName: name, config: { group: "standard-personal", logo: undefined, name }, executable: true, models: [] }) as any;
    function Probe() {
      const nav = useModelProviderNavigation({
        presetProviders: PRESET_PROVIDER_SPECS.map((s) => ({ ...s, provider: null })),
        modelProviders: [custom("c1", "Kimi"), custom("c2", "Ollama")],
        selectedNodeKey: null,
        setSelectedNodeKey: () => {},
        intl: { formatMessage: ({ id }: { id: string }) => id } as never,
      });
      groups = nav.navigationGroups;
      return null;
    }
    renderToString(createElement(Probe));
    expect(groups.length).toBe(1);
    expect(groups[0].title).toBe("settings.modelProvider.presetTitle");
    const types = groups[0].items.map((i: any) => i.type);
    expect(types.filter((t: string) => t === "preset").length).toBe(PRESET_PROVIDER_SPECS.length);
    expect(types.filter((t: string) => t === "custom").length).toBe(2);
    expect(groups.some((g) => g.title === "settings.modelProvider.customTitle")).toBe(false);
  });
});
