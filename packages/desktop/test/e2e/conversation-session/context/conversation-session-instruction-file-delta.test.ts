// IFD01-IFD04 instruction file delta announcement candidates (docs/conversation-session-case-catalog.md "instruction file delta announcement").
// An already sent instruction announcement is not rewritten: editing the file while running does not reread; after cold recovery and compaction reread, only a delta is appended at the end.
// All assertions read the upstream request body; remove cache_control before comparing (the breakpoint moves with the request tail and is not history content).
import { execFile } from "node:child_process";
import { access, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import { assertProviderToolContracts } from "#e2e/helpers/provider-prefix";
import {
  clearAppData,
  DEFAULT_WORKSPACE,
  setInputValueByTestIdDom,
  waitForDefaultWorkspaceReady,
} from "#e2e/helpers/desktop-app";
import {
  getUpstreamRequestEvidence,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import {
  resolveSeededReplayBaseUrl,
  seedCustomAnthropicMessagesProvider,
} from "#e2e/helpers/custom-openai-provider-store";
import {
  restartIntoWorkspacePreservingProfile,
  seedTurboAgentStartupModel,
} from "#e2e/helpers/model-provider-restart-runtime";
import {
  ensureUpstreamProviderForE2E,
  UPSTREAM_MODEL,
  UPSTREAM_PROVIDER_ID,
} from "#e2e/helpers/upstream-provider";
import {
  clickV4Send,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4CompactMarker,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const execFileAsync = promisify(execFile);
const AGENTS_PATH = join(DEFAULT_WORKSPACE, "AGENTS.md");
const RULE_V1 = "IFD_RULE_V1 original rule";
const RULE_V2 = "IFD_RULE_V2 changed between turns";
const RULE_V3 = "IFD_RULE_V3 changed before compact";
const COMPACT_REQUEST = "CRITICAL: Respond with TEXT ONLY";
const FULL_HEAD = "Codebase and user instructions are shown below.";
const DELTA_HEAD = "Instruction files were re-read";
const PROJECT_TYPE = "(project instructions, checked into the codebase):";

const TURNS = {
  u1: { marker: "E2E_IFD_U1", reply: "IFD_A1" },
  u2: { marker: "E2E_IFD_U2_EDITED", reply: "IFD_A2" },
  u3: { marker: "E2E_IFD_U3_COLD", reply: "IFD_A3" },
  u4: { marker: "E2E_IFD_U4_AGAIN", reply: "IFD_A4" },
  u5: { marker: "E2E_IFD_U5_REMOVED", reply: "IFD_A5" },
  c1: { marker: "E2E_IFD_C1", reply: "IFD_C_A1" },
  c2: { marker: "E2E_IFD_C2_COMPACTED", reply: "IFD_C_A2" },
} as const;

type TurnName = keyof typeof TURNS;
type ProviderRequest = { messages: ProviderMessage[]; system?: unknown; tools?: unknown };
type ProviderMessage = { role: string; content: unknown };
type TextBlock = { message: number; block: number; role: string; text: string };

const recorded: Record<string, unknown> = {};
const GIT_ROOT = join(DEFAULT_WORKSPACE, ".git");
// A root that this case git-inits itself; when the workspace was already a repository, do not init, and do not delete it on cleanup either.
let createdGitRoot = false;

describe("IFD 指令文件增量公告", () => {
  // Each case prepares its own git root, AGENTS.md and provider, so running IFD04 alone also works; cleanup is symmetric with setup.
  afterEach(async function () {
    if (this.currentTest?.state === "failed") {
      await browser.saveScreenshot(
        artifactPath(`IFD-failure-${this.currentTest.title.slice(0, 5)}.png`),
      );
    }
    await rm(AGENTS_PATH, { force: true });
    if (createdGitRoot) await rm(GIT_ROOT, { force: true, recursive: true });
    createdGitRoot = false;
  });
  after(async () => {
    await writeFile(artifactPath("IFD-requests.json"), JSON.stringify(recorded, null, 2));
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("IFD01–IFD03：运行中改文件不重读，冷恢复追加变更与删除增量", async function () {
    this.timeout(480_000);
    await prepareCase(RULE_V1);

    const r1 = await sendTurn("u1", "FIRST: hello.");
    const sessionId = await idleSessionId("U1 没有完成");
    const full1 = expectOneFullAnnouncement(r1, RULE_V1);
    const path = announcedPath(full1);

    // IFD01: edit the file while running; the next request does not reread and appends no delta.
    await writeAgents(RULE_V2);
    const r2 = await sendTurn("u2", "SECOND: hello again.");
    expectStrictPrefix(r1, r2, "U1 → U2");
    expect(JSON.stringify(r2)).not.toContain(RULE_V2);
    expect(deltaAnnouncements(r2)).toEqual([]);
    expect(fullAnnouncements(r2)).toEqual([full1]);

    // IFD02: reread after cold recovery; the first-turn announcement is not rewritten, and in the new user message the delta comes first and then the prompt.
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE);
    await selectV4TaskById(sessionId, 30_000);
    await waitForV4TimelineContaining(TURNS.u2.reply);
    const r3 = await sendTurn("u3", "THIRD: after resume.");
    expectStrictPrefix(r2, r3, "U2 → cold U3");
    expect(stripCacheControl(r3.system)).toEqual(stripCacheControl(r2.system));
    assertProviderToolContracts(r2.tools, r3.tools);
    expect(fullAnnouncements(r3)).toEqual([full1]);
    expectDeltaBeforePrompt(
      r3,
      "u3",
      `<system-reminder>\n${DELTA_HEAD} when this session started; these differ from their earlier copies — each replaces its earlier copy, and the instructions preamble above still applies:\n\nContents of ${path} ${PROJECT_TYPE}\n\n${RULE_V2}\n</system-reminder>`,
    );

    const r4 = await sendTurn("u4", "FOURTH: once more.");
    expectStrictPrefix(r3, r4, "cold U3 → U4");
    expect(deltaAnnouncements(r4)).toHaveLength(1);

    // IFD03: delete the file during exit; after cold recovery append a deletion delta.
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: () => rm(AGENTS_PATH, { force: true }),
    });
    await selectV4TaskById(sessionId, 30_000);
    await waitForV4TimelineContaining(TURNS.u4.reply);
    const r5 = await sendTurn("u5", "FIFTH: after delete.");
    expectStrictPrefix(r4, r5, "U4 → cold U5");
    expect(fullAnnouncements(r5)).toEqual([full1]);
    expectDeltaBeforePrompt(
      r5,
      "u5",
      `<system-reminder>\n${DELTA_HEAD} when this session started.\n\nInstructions no longer present: ${path}\n</system-reminder>`,
    );
  });

  it("IFD04：手动 compact 后按重读的内容公告", async function () {
    this.timeout(360_000);
    await prepareCase(RULE_V1);

    const c1 = await sendTurn("c1", "FIRST: hello.");
    expectOneFullAnnouncement(c1, RULE_V1);

    await writeAgents(RULE_V3);
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "/compact", {
      timeout: 15_000,
      timeoutMsg: "composer 输入框没有出现",
    });
    await clickV4Send();
    await waitForV4CompactMarker({ origin: "manual", status: "success" }, 90_000);
    await idleSessionId("compact 后没有回到空闲态");
    recorded.compact = (
      await getUpstreamRequestEvidence({ includes: [TURNS.c1.marker, COMPACT_REQUEST] })
    ).at(-1)?.requestJson;

    const c2 = await sendTurn("c2", "SECOND: after compact.");
    const text = JSON.stringify(c2);
    expect(text).toContain(RULE_V3);
    if (text.includes(RULE_V1)) {
      // The kept segment carries the complete old announcement: do not place it before the summary, append the compaction delta at the end of the request, and do not rewrite the old announcement.
      const deltas = deltaAnnouncements(c2);
      expect(deltas).toHaveLength(1);
      expect(deltas[0]).toContain(`${DELTA_HEAD} after the conversation was compacted;`);
      expect(deltas[0]).toContain(RULE_V3);
    } else {
      // The kept segment has no complete block (same when empty): announce the complete block in the initial format.
      expectOneFullAnnouncement(c2, RULE_V3);
      expect(deltaAnnouncements(c2)).toEqual([]);
    }
  });
});

async function prepareCase(rule: string) {
  // Instruction files are looked up upward to the nearest git root. When the E2E workspace is inside a repository directory and is not its own repository,
  // after deleting the workspace AGENTS.md the AGENTS.md at the repository root would be read; an independent git repository makes the lookup stop at the workspace.
  // When the workspace was already a repository the lookup stops here anyway, so do not re-init, and do not delete the original .git on cleanup.
  createdGitRoot = !(await access(GIT_ROOT).then(
    () => true,
    () => false,
  ));
  if (createdGitRoot) await execFileAsync("git", ["init", "-q"], { cwd: DEFAULT_WORKSPACE });
  await writeAgents(rule);
  await setupProvider();
  await prepareV4ConversationE2E({ skipProvider: true });
}

async function setupProvider() {
  await waitForDefaultWorkspaceReady();
  await ensureUpstreamProviderForE2E({ skipToolbarSelection: true });
  // The 240-token window of the generic fixture triggers auto compact; this case requires compression only on a manual /compact.
  await seedCustomAnthropicMessagesProvider({
    baseURL: await resolveSeededReplayBaseUrl(),
    modelId: UPSTREAM_MODEL,
    providerId: UPSTREAM_PROVIDER_ID,
    providerName: "Instruction File Delta Fixture",
  });
  await seedTurboAgentStartupModel(UPSTREAM_PROVIDER_ID, UPSTREAM_MODEL);
  await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE);
}

async function writeAgents(rule: string) {
  await writeFile(AGENTS_PATH, `${rule}\n`, "utf8");
}

async function sendTurn(name: TurnName, text: string): Promise<ProviderRequest> {
  const { marker, reply } = TURNS[name];
  await sendV4Prompt(`${marker} ${text} Reply with exactly "${reply}".`);
  await waitForV4AssistantMessageContaining(reply, 60_000);
  await idleSessionId(`${marker} 没有完成`);
  const query = { lastUserMessageIncludes: [marker], excludes: [COMPACT_REQUEST] };
  await waitForUpstreamRequest(query, `${marker} 没有上游请求`, 30_000);
  const request = (await getUpstreamRequestEvidence(query)).at(-1)?.requestJson;
  if (!isProviderRequest(request)) throw new Error(`${marker} 的上游请求不是 Messages 请求`);
  recorded[name] = request;
  return request;
}

async function idleSessionId(timeoutMsg: string): Promise<string> {
  const snapshot = await waitForV4Pane(
    (current) => Boolean(current.sessionId && current.sessionId !== "draft") && !current.canStop,
    timeoutMsg,
    90_000,
  );
  return snapshot.sessionId!;
}

function isProviderRequest(value: unknown): value is ProviderRequest {
  return Boolean(
    value && typeof value === "object" && Array.isArray((value as ProviderRequest).messages),
  );
}

function textBlocks(request: ProviderRequest): TextBlock[] {
  return request.messages.flatMap((message, messageIndex) => {
    const content =
      typeof message.content === "string"
        ? [{ type: "text", text: message.content }]
        : Array.isArray(message.content)
          ? (message.content as Array<{ type?: string; text?: unknown }>)
          : [];
    return content.flatMap((block, blockIndex) =>
      block.type === "text" && typeof block.text === "string"
        ? [{ message: messageIndex, block: blockIndex, role: message.role, text: block.text }]
        : [],
    );
  });
}

function fullAnnouncements(request: ProviderRequest): string[] {
  return textBlocks(request)
    .filter((block) => block.text.includes(FULL_HEAD))
    .map((block) => block.text);
}

function deltaAnnouncements(request: ProviderRequest): string[] {
  return textBlocks(request)
    .filter((block) => block.text.includes(DELTA_HEAD))
    .map((block) => block.text);
}

function expectOneFullAnnouncement(request: ProviderRequest, rule: string): string {
  const full = fullAnnouncements(request);
  expect(full).toHaveLength(1);
  expect(full[0]).toContain(`AGENTS.md ${PROJECT_TYPE}\n\n${rule}\n</system-reminder>`);
  return full[0] ?? "";
}

function announcedPath(full: string): string {
  const match = /Contents of (\S+AGENTS\.md) \(project instructions/.exec(full);
  if (!match?.[1]) throw new Error("完整公告里没有 AGENTS.md 路径");
  return match[1];
}

/** The delta is in the last user message, placed before this turn's prompt, compared verbatim (ending with a newline when a prompt block follows). */
function expectDeltaBeforePrompt(request: ProviderRequest, name: TurnName, expected: string) {
  const blocks = textBlocks(request);
  const lastUser = blocks.filter((block) => block.role === "user").at(-1)?.message;
  const own = blocks.filter((block) => block.message === lastUser);
  const prompt = own.findIndex((block) => block.text.includes(TURNS[name].marker));
  const deltas = own.filter((block) => block.text.includes(DELTA_HEAD));
  expect(deltas).toHaveLength(1);
  expect(own.indexOf(deltas[0]!)).toBeLessThan(prompt);
  expect(deltas[0]?.text).toBe(`${expected}\n`);
}

function expectStrictPrefix(previous: ProviderRequest, next: ProviderRequest, label: string) {
  const before = stripCacheControl(previous.messages);
  const after = stripCacheControl(next.messages);
  if (after.length <= before.length) {
    throw new Error(`${label} 没有在尾部追加：previous=${before.length}, next=${after.length}`);
  }
  // The last user message of the previous request may merge with later user content in the next request; compare only the messages before it and the block prefix.
  const head = before.slice(0, -1);
  expect(after.slice(0, head.length)).toEqual(head);
  const lastBefore = blocksOf(before.at(-1));
  expect(blocksOf(after[head.length]).slice(0, lastBefore.length)).toEqual(lastBefore);
}

function blocksOf(message: unknown): unknown[] {
  const content = (message as ProviderMessage | undefined)?.content;
  return typeof content === "string"
    ? [{ type: "text", text: content }]
    : ((content as unknown[]) ?? []);
}

function stripCacheControl<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value ?? null, (key, inner) => (key === "cache_control" ? undefined : inner)),
  ) as T;
}

function artifactPath(name: string): string {
  return join(process.env.SPARK_E2E_ARTIFACT_DIR ?? join(process.cwd(), ".e2e-artifacts"), name);
}
