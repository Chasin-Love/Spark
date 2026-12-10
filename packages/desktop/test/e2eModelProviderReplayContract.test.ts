import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { shouldPrepareCodingPlanTeamMock } from "./e2e/helpers/coding-plan-mock-env.js";

it("连续切模回放隔离启动账号控制面，避免假 JWT 请求线上后遮挡模型菜单", () => {
  expect(
    shouldPrepareCodingPlanTeamMock([
      "./test/e2e/conversation-session/models/conversation-session-active-model-context.test.ts",
    ]),
  ).toBe(true);
});

interface ReplayFixtureFile {
  fixtures: Array<{
    id: string;
    match: { pathIncludes?: string };
    response: { body?: string; text?: unknown; headers?: Record<string, string> };
  }>;
}

function readReplayFixture(relativePath: string): ReplayFixtureFile {
  return JSON.parse(
    readFileSync(new URL(relativePath, import.meta.url), "utf8"),
  ) as ReplayFixtureFile;
}

describe("model provider E2E replay contract", () => {
  it.each([
    "conversation-session-model-provider-effective-selection.test.ts",
    "off-peak-create-manage.test.ts",
  ])("isolates account control-plane for %s", (spec) => {
    expect(shouldPrepareCodingPlanTeamMock([`./test/e2e/${spec}`])).toBe(true);
  });
  it("starts the Coding Plan mock for both split Turbo specs", () => {
    // Bug root cause: the Coding Plan spec decision has been extracted from wdio.conf.ts into a standalone helper; continuing to scan the entry
    // source would false-positive while the behavior is still correct. Verifying the matcher directly is what constrains the actual mock startup contract.
    expect(
      shouldPrepareCodingPlanTeamMock([
        "./test/e2e/conversation-session/models/conversation-session-model-provider-turbo-recovery.test.ts",
      ]),
    ).toBe(true);
    expect(
      shouldPrepareCodingPlanTeamMock([
        "./test/e2e/conversation-session/models/conversation-session-model-provider-turbo-switch.test.ts",
      ]),
    ).toBe(true);
  });

  it("covers both seeded OpenAI and startup Anthropic transports for restart cases", () => {
    const restart = readReplayFixture(
      "./e2e/fixtures/upstream/conversation-session/conversation-session-model-provider-restart-recovery.json",
    );
    const baseFixtureIds = ["model-provider-restart-title", "model-provider-restart-r01"];

    for (const id of baseFixtureIds) {
      const openai = restart.fixtures.find((fixture) => fixture.id === id);
      const anthropic = restart.fixtures.find((fixture) => fixture.id === `${id}-anthropic`);
      expect(openai?.match.pathIncludes).toBe("/chat/completions");
      expect(openai?.response.body).toBeDefined();
      expect(anthropic?.match.pathIncludes).toBe("/messages");
      if (id.endsWith("title")) expect(anthropic?.response.body).toBeDefined();
      else expect(anthropic?.response.text).toBeDefined();
    }
  });
});

it.each([
  "conversation-session-pasted-image-path-projection",
  "conversation-session-model-provider-restart-recovery",
  "conversation-session-background-bash-output",
  "conversation-session-model-provider-turbo-recovery",
  "conversation-session-bash-direct-output",
  "conversation-session-model-provider-settings-transition",
])("%s 的非流式标题请求返回可解析 JSON", (name) => {
  const file = readReplayFixture(`./e2e/fixtures/upstream/conversation-session/${name}.json`);
  const titles = file.fixtures.filter((item) => item.id.includes("title"));
  // The title is requested independently after first send; without the fixture the main-flow assertion can still pass.
  expect(titles.length).toBeGreaterThan(0);
  for (const fixture of titles) {
    expect(fixture.response.headers?.["content-type"]).toContain("application/json");
    const body = JSON.parse(fixture.response.body!);
    const text =
      fixture.match.pathIncludes === "/messages"
        ? body.content[0].text
        : body.choices[0].message.content;
    expect(JSON.parse(text).title).toBeTruthy();
  }
});
