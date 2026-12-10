import type { HighspeedMockScenario } from "@spark/shared";

export const HIGHSPEED_MOCK_SCENARIO_ENV = "SPARK_HIGHSPEED_MOCK_SCENARIO";

// The Mock scenario is fixed inside the Host process with a 2-minute cooldown after a draw, so one spec file completes only one draw,
// and each scenario maps to one spec file (docs/highspeed/highspeed-card-spec.md section 7).
// Filenames are not substrings of each other, so includes matching never crosses scenarios.
const HIGHSPEED_E2E_SPEC_SCENARIOS: ReadonlyArray<readonly [string, HighspeedMockScenario]> = [
  ["conversation-session-highspeed-card.test.ts", "hit-fast"],
  ["conversation-session-highspeed-card-draw-timeout.test.ts", "hit-after-timeout"],
  ["conversation-session-highspeed-card-draw-miss.test.ts", "miss"],
  ["conversation-session-highspeed-card-fallback-unlocks-model.test.ts", "hit-invalid-model"],
  ["conversation-session-highspeed-card-admission-retains-draft.test.ts", "hit-invalid-model"],
  ["conversation-session-highspeed-queue-edit.test.ts", "hit-queue-edit"],
];

/** An unregistered spec returns null: the Host does not assemble the Mock, avoiding ordinary sessions accidentally drawing a card in the default suite. */
export function resolveHighspeedE2EMockScenario(
  specs: readonly string[],
): HighspeedMockScenario | null {
  for (const spec of specs) {
    const normalized = spec.replaceAll("\\", "/");
    const matched = HIGHSPEED_E2E_SPEC_SCENARIOS.find(([marker]) => normalized.includes(marker));
    if (matched) return matched[1];
  }
  return null;
}
