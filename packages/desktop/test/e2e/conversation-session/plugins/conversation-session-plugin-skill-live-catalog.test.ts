// Run: pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec ./test/e2e/conversation-session/plugins/conversation-session-plugin-skill-live-catalog.test.ts
// Contract: docs/skills-live-catalog.md. An open session follows skill directory changes: a new skill only appends one line,
// after a plugin is disabled its skill can no longer be loaded, and the list already sent is not rewritten and no removal notice is sent.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import { PLUGIN_MCP_PLUGIN_ID } from "#e2e/helpers/plugin-mcp-skill";
import {
  getLatestUpstreamToolResultByToolCallId,
  getUpstreamRequestEvidence,
  waitForUpstreamRequestContaining,
} from "#e2e/helpers/conversation-session-network";
import {
  prepareV4ConversationE2E,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
} from "#e2e/helpers/v4-conversation";
import { ensureToolCrossProductFullAccessMode } from "#e2e/helpers/conversation-session-tool-cross-product";

const FIRST_MARKER = "E2E_SKILL_LIVE_FIRST";
const SECOND_MARKER = "E2E_SKILL_LIVE_SECOND";
const THIRD_MARKER = "E2E_SKILL_LIVE_THIRD";
const FIRST_REPLY = "skill-live-first-ok";
const SECOND_REPLY = "skill-live-second-ok";
const THIRD_REPLY = "skill-live-third-ok";
const LOAD_LIVE_TOOL_ID = "toolu_e2e_skill_live_load";
const LOAD_PLUGIN_TOOL_ID = "toolu_e2e_skill_live_plugin";
const LIVE_SKILL_NAME = "e2e-live-skill";
const LIVE_SKILL_LINE = `- ${LIVE_SKILL_NAME}: E2E live catalog skill marker`;
// The body marker appears only in SKILL.md and tool_result, and does not take part in provider matching.
const LIVE_SKILL_BODY = "skill-live-body-marker";
const PLUGIN_SKILL_NAME = "e2e-plugin-mcp-ping:plugin-mcp-ping";
const PLUGIN_SKILL_LINE = `- ${PLUGIN_SKILL_NAME}: E2E workspace Plugin skill marker`;

describe("Skill live catalog in an open session E2E", () => {
  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("appends a new workspace skill and stops loading a disabled plugin skill", async function () {
    this.timeout(300000);

    await prepareV4ConversationE2E();
    await ensureToolCrossProductFullAccessMode();
    await sendV4Prompt(`${FIRST_MARKER}: Do not call tools; reply with exactly ${FIRST_REPLY}.`);
    await waitForUpstreamRequestContaining(FIRST_MARKER, 60000);
    await waitForV4AssistantMessageContaining(FIRST_REPLY);
    const first = await lastMainRequest(FIRST_MARKER);
    expect(countOf(first, PLUGIN_SKILL_LINE)).toBe(1);
    expect(countOf(first, LIVE_SKILL_LINE)).toBe(0);

    // In the same session: first disable the workspace plugin, then create a new workspace skill. Every re-read is a full read,
    // and the read that picks up the new skill necessarily also reads the disabled config.
    await disableWorkspacePlugin();
    await writeWorkspaceSkill();

    await sendV4Prompt(
      `${SECOND_MARKER}: Call Skill with ${LIVE_SKILL_NAME}, then reply with exactly ${SECOND_REPLY}.`,
    );
    await waitForV4AssistantMessageContaining(SECOND_REPLY);
    // When the Skill tool misses, immediately do one full re-read: a just-written skill is not affected by the debounce window.
    const loaded = await getLatestUpstreamToolResultByToolCallId(LOAD_LIVE_TOOL_ID);
    expect(loaded?.content).toContain(LIVE_SKILL_BODY);
    const second = await lastMainRequest(SECOND_MARKER);
    // A new skill appends one line; the list already sent is not rewritten, and a disabled plugin's skill sends no removal notice.
    expect(countOf(second, LIVE_SKILL_LINE)).toBe(1);
    expect(countOf(second, PLUGIN_SKILL_LINE)).toBe(1);

    await sendV4Prompt(
      `${THIRD_MARKER}: Call Skill with ${PLUGIN_SKILL_NAME}, then reply with exactly ${THIRD_REPLY}.`,
    );
    await waitForV4AssistantMessageContaining(THIRD_REPLY);
    const refused = await getLatestUpstreamToolResultByToolCallId(LOAD_PLUGIN_TOOL_ID);
    // A skill that cannot be found is returned as a failure by the Skill handler and wrapped by the executor (00-tool-change-chain.md "Wrapping and wording of tool errors").
    expect(refused?.content).toContain(`<tool_use_error>Unknown skill: ${PLUGIN_SKILL_NAME}`);
    const third = await lastMainRequest(THIRD_MARKER);
    // Later requests do not repeat the announcement.
    expect(countOf(third, LIVE_SKILL_LINE)).toBe(1);
  });
});

async function disableWorkspacePlugin(): Promise<void> {
  const { workspace } = getE2EAppDataPaths();
  const configPath = join(workspace, ".spark", "config.json");
  const config = JSON.parse(await readFile(configPath, "utf8")) as {
    plugins?: { enabledPlugins?: Record<string, boolean> };
  };
  await writeFile(
    configPath,
    `${JSON.stringify(
      {
        ...config,
        plugins: {
          ...config.plugins,
          enabledPlugins: { ...config.plugins?.enabledPlugins, [PLUGIN_MCP_PLUGIN_ID]: false },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}

async function writeWorkspaceSkill(): Promise<void> {
  const { workspace } = getE2EAppDataPaths();
  const directory = join(workspace, ".spark", "skills", LIVE_SKILL_NAME);
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "SKILL.md"),
    `---\nname: ${LIVE_SKILL_NAME}\ndescription: E2E live catalog skill marker\n---\n\n${LIVE_SKILL_BODY}\n`,
    "utf8",
  );
}

/** The last main request of this round (excluding the title sidecar); it carries the full history so far. */
async function lastMainRequest(marker: string): Promise<unknown> {
  const records = await getUpstreamRequestEvidence({ includes: [marker] });
  const record = records.at(-1);
  expect(record).toBeDefined();
  return record?.requestJson;
}

function countOf(requestJson: unknown, text: string): number {
  return JSON.stringify(requestJson).split(text).length - 1;
}
