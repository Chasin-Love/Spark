// RL01-RL09 Agent reply language (docs/conversation-session-case-catalog.md "Agent reply language").
// The reply language is a free-text setting under "Behavior and tools" (empty by default), held by Main and pushed to each window's Host;
// it reaches the model only through the language input attachment, announced only when the value changes; the system prefix is unchanged.
// All assertions read the upstream request body; remove cache_control before comparing (the breakpoint moves with the request tail and is not history content).
// Run both the non-MCS and MCS projections once: the announcement is in the user-side <system-reminder> and the role: system message respectively.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import {
  clearAppData,
  DEFAULT_WORKSPACE,
  getE2EAppDataPaths,
  setInputValueByTestIdDom,
  setReplyLanguageInSettings,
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
import { openSubagentHostWindow } from "#e2e/helpers/subagent-host-window";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import {
  ensureUpstreamProviderForE2E,
  selectUpstreamProviderModelById,
  UPSTREAM_MODEL,
  UPSTREAM_PROVIDER_ID,
  waitForUpstreamModelSelected,
} from "#e2e/helpers/upstream-provider";
import {
  clickV4Send,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  waitForV4AssistantMessageContaining,
  waitForV4CompactMarker,
  waitForV4Pane,
} from "#e2e/helpers/v4-conversation";

const COMPACT_REQUEST = "CRITICAL: Respond with TEXT ONLY";
const TITLE_REQUEST = "Generate a concise title";
const DEFAULT_TITLE_RULE = "Use the user's primary language.";
const CLEARED = "The language preference was cleared. Match the user's language.";
const PROVIDER_NAME = "Reply Language Fixture";

// Markers are not prefixes of each other: the fixture and the request query match by substring.
const TURNS = {
  default: { marker: "E2E_RL_DEFAULT", reply: "RL_A_DEFAULT" },
  set: { marker: "E2E_RL_SET", reply: "RL_A_SET" },
  same: { marker: "E2E_RL_SAME", reply: "RL_A_SAME" },
  changed: { marker: "E2E_RL_CHANGED", reply: "RL_A_CHANGED" },
  compacted: { marker: "E2E_RL_COMPACTED", reply: "RL_A_COMPACTED" },
  resumed: { marker: "E2E_RL_RESUMED", reply: "RL_A_RESUMED" },
  newTask: { marker: "E2E_RL_NEWTASK", reply: "RL_A_NEWTASK" },
  cleared: { marker: "E2E_RL_CLEARED", reply: "RL_A_CLEARED" },
  afterClear: { marker: "E2E_RL_AFTERCLEAR", reply: "RL_A_AFTERCLEAR" },
  otherWindow: { marker: "E2E_RL_OTHERWINDOW", reply: "RL_A_OTHERWINDOW" },
} as const;

const SCENARIOS = [
  { name: "non-mcs", model: UPSTREAM_MODEL, mcs: false, reminderRole: "user" },
  // Whether MCS is used is decided by the model config's supportsMidConversationSystem.
  { name: "mcs", model: "claude-opus-4-8", mcs: true, reminderRole: "system" },
] as const;

type Scenario = (typeof SCENARIOS)[number];
type TurnName = keyof typeof TURNS;
type ProviderRequest = { messages: { role?: string }[]; model?: string; system?: unknown };
type Announced = { language: string; role?: string };

const recorded: Record<string, unknown> = {};

describe("RL Agent 回复语言", () => {
  afterEach(async function () {
    if (this.currentTest?.state === "failed") {
      await browser.saveScreenshot(artifactPath("RL-failure.png"));
    }
  });
  after(async () => {
    await writeFile(artifactPath("RL-requests.json"), JSON.stringify(recorded, null, 2));
    await clearAppData();
  });

  for (const scenario of SCENARIOS) {
    it(`RL01–RL09（${scenario.name}）：设置变化才公告，compact 后重述，冷恢复不重复，清除一次，多窗口生效，标题跟随公告语言`, async function () {
      this.timeout(600_000);
      await setupProvider(scenario.model, scenario.mcs);
      await prepareV4ConversationE2E({ skipProvider: true, resetDraftBeforeProvider: true });
      // The second variant reuses the project draft left by the previous variant, whose model preference points to a replaced model, showing "Choose model".
      // Select the model per variant on the final draft, without depending on side effects of draft initialization.
      await selectUpstreamProviderModelById(scenario.model, {
        includePlainModelFallback: false,
        providerId: UPSTREAM_PROVIDER_ID,
        providerName: PROVIDER_NAME,
      });
      await waitForUpstreamModelSelected(scenario.model, {
        includePlainModelFallback: false,
        providerId: UPSTREAM_PROVIDER_ID,
      });
      // The previous variant finally changed the setting to Deutsch; each variant starts from unset (the first variant is already empty, so this step writes nothing to disk).
      await setReplyLanguageInSettings("");
      const send = (name: TurnName, text: string) => sendTurn(scenario, name, text);
      const expectAnnounced = (request: ProviderRequest, languages: string[], cleared = 0) => {
        const found = announcements(request);
        expect(found.map((item) => item.language)).toEqual(languages);
        expect(countCleared(request)).toBe(cleared);
        // The role carrying the announcement proves this variant took the expected projection.
        expect(found.every((item) => item.role === scenario.reminderRole)).toBe(true);
      };

      // RL01: empty by default, no announcement; the title follows the default rules.
      const r1 = await send("default", "FIRST: hello.");
      const sessionId = await idleSessionId("RL01 首轮没有完成");
      expect(r1.model).toBe(scenario.model);
      expectAnnounced(r1, []);
      expect(JSON.stringify(r1.system ?? null)).not.toContain("# Language");
      const defaultTitle = await titleRequestOf(scenario, "default");
      expect(defaultTitle).toContain(DEFAULT_TITLE_RULE);
      expect(defaultTitle).not.toContain("Write the title in");

      // RL02: enter the original text and save; the next turn has exactly one announcement, with the body using the original text directly.
      await setReplyLanguageInSettings("简体中文");
      await selectV4TaskById(sessionId, 30_000);
      const r2 = await send("set", "SECOND: after setting the language.");
      expectAnnounced(r2, ["简体中文"]);
      expect(JSON.stringify(r2.system ?? null)).not.toContain("# Language");
      expectStrictPrefix(r1, r2, "RL01 → RL02");

      // RL03: the value is unchanged, no more announcement.
      const r3 = await send("same", "THIRD: same language.");
      expectAnnounced(r3, ["简体中文"]);
      expectStrictPrefix(r2, r3, "RL02 → RL03");

      // RL04: change the value; only one is appended, and the old announcement is not rewritten.
      await setReplyLanguageInSettings("日本語");
      await selectV4TaskById(sessionId, 30_000);
      const r4 = await send("changed", "FOURTH: after changing the language.");
      expectAnnounced(r4, ["简体中文", "日本語"]);
      expectStrictPrefix(r3, r4, "RL03 → RL04");

      // RL05: after a manual compact, the first request has exactly one restated announcement.
      const announcedBeforeCompact = languagePartIds(sessionId);
      await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "/compact", {
        timeout: 15_000,
        timeoutMsg: "composer 输入框没有出现",
      });
      await clickV4Send();
      await waitForV4CompactMarker({ origin: "manual", status: "success" }, 90_000);
      await idleSessionId("compact 后没有回到空闲态");
      // Before the next turn is sent, the store already has one more language announcement: it comes from the compaction restatement, not from a re-issue by the next turn's collection.
      expect(
        languagePartIds(sessionId).filter((id) => !announcedBeforeCompact.includes(id)),
      ).toHaveLength(1);
      const r5 = await send("compacted", "FIFTH: after compact.");
      expectAnnounced(r5, ["日本語"]);
      expect(stripCacheControl(r5.system)).toEqual(stripCacheControl(r1.system));

      // RL06: restart the App, CLI cold recovery. The Host gets the setting from InitLocal, and the same value is not announced again;
      // when it does not get it the Host answers null, and an extra clearing announcement would appear here.
      await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE);
      await selectV4TaskById(sessionId, 30_000);
      const r6 = await send("resumed", "SIXTH: after restart.");
      expectAnnounced(r6, ["日本語"]);
      expectStrictPrefix(r5, r6, "RL05 → RL06（冷恢复）");

      // RL07: the first turn of a new task announces the current setting; the title is written in the announced language.
      // Create new in the same project: the sidebar global new switches to the draft workspace, and the next variant's setup requires the current one to be DEFAULT_WORKSPACE.
      await startDraftFromProject(DEFAULT_WORKSPACE);
      const r7 = await send("newTask", "SEVENTH: new task.");
      const newSessionId = await idleSessionId("RL07 新任务首轮没有完成");
      expectAnnounced(r7, ["日本語"]);
      const languageTitle = await titleRequestOf(scenario, "newTask");
      expect(languageTitle).toContain("Write the title in 日本語.");
      expect(languageTitle).not.toContain(DEFAULT_TITLE_RULE);

      // RL08: clear the setting; the clearing announcement is sent only once.
      await setReplyLanguageInSettings("");
      await selectV4TaskById(newSessionId, 30_000);
      const r8 = await send("cleared", "EIGHTH: after clearing the language.");
      expectAnnounced(r8, ["日本語"], 1);
      expectStrictPrefix(r7, r8, "RL07 → RL08");
      const r9 = await send("afterClear", "NINTH: still cleared.");
      expectAnnounced(r9, ["日本語"], 1);
      expectStrictPrefix(r8, r9, "RL08 → RL08 第二轮");

      // RL09: change the setting in the second window; the first window's Host also gets the new value (Main pushes to every Host).
      // The second window restores to the draft workspace rather than DEFAULT_WORKSPACE; this case uses only its settings page, and does not wait for the workspace path.
      const firstHandle = await browser.getWindowHandle();
      // Borrow only its window-opening flow (the product activate path), and inject no fault.
      const second = await openSubagentHostWindow();
      try {
        await setReplyLanguageInSettings("Deutsch");
      } finally {
        await browser.electron.execute(
          (electron, id) => electron.BrowserWindow.fromId(id)?.destroy(),
          second.windowId,
        );
        await browser.switchToWindow(firstHandle);
      }
      await selectV4TaskById(newSessionId, 30_000);
      const r10 = await send("otherWindow", "TENTH: changed in another window.");
      expectAnnounced(r10, ["日本語", "Deutsch"], 1);
      expectStrictPrefix(r9, r10, "RL08 → RL09");
    });
  }
});

async function setupProvider(modelId: string, supportsMidConversationSystem: boolean) {
  await waitForDefaultWorkspaceReady();
  await ensureUpstreamProviderForE2E({ skipToolbarSelection: true });
  // The 240-token window of the generic fixture triggers auto compact; this case compresses only on a manual /compact.
  await seedCustomAnthropicMessagesProvider({
    baseURL: await resolveSeededReplayBaseUrl(),
    modelId,
    providerId: UPSTREAM_PROVIDER_ID,
    providerName: PROVIDER_NAME,
    supportsMidConversationSystem,
  });
  await seedTurboAgentStartupModel(UPSTREAM_PROVIDER_ID, modelId);
  await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE);
}

/** The two variants share one set of fixtures (matched by marker substring), and the request query is distinguished by a marker carrying the variant name. */
function markerOf(scenario: Scenario, name: TurnName): string {
  return `${TURNS[name].marker}_${scenario.name}`;
}

/** The title request after the task's first turn ends (the serialized request body). */
async function titleRequestOf(scenario: Scenario, firstTurn: TurnName): Promise<string> {
  const query = { includeTitle: true, includes: [TITLE_REQUEST, markerOf(scenario, firstTurn)] };
  await waitForUpstreamRequest(query, `${firstTurn} 之后没有标题请求`, 60_000);
  const title = JSON.stringify((await getUpstreamRequestEvidence(query)).at(-1)?.requestJson);
  recorded[`${scenario.name}.title.${firstTurn}`] = title;
  return title;
}

async function sendTurn(
  scenario: Scenario,
  name: TurnName,
  text: string,
): Promise<ProviderRequest> {
  const marker = markerOf(scenario, name);
  const { reply } = TURNS[name];
  await sendV4Prompt(`${marker} ${text} Reply with exactly "${reply}".`);
  await waitForV4AssistantMessageContaining(reply, 60_000);
  await idleSessionId(`${marker} 没有完成`);
  const query = { lastUserMessageIncludes: [marker], excludes: [COMPACT_REQUEST] };
  await waitForUpstreamRequest(query, `${marker} 没有上游请求`, 30_000);
  const request = (await getUpstreamRequestEvidence(query)).at(-1)?.requestJson;
  if (!isProviderRequest(request)) throw new Error(`${marker} 的上游请求不是 Messages 请求`);
  recorded[`${scenario.name}.${name}`] = request;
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

/** Traverse all strings in every message. */
function visitStrings(request: ProviderRequest, onString: (value: string, role?: string) => void) {
  for (const message of request.messages) {
    const visit = (value: unknown) => {
      if (typeof value === "string") onString(value, message.role);
      else if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") Object.values(value).forEach(visit);
    };
    visit(message);
  }
}

/**
 * List, in order of appearance, the language of each language announcement and the role of the message it is in.
 * The language is free text and may contain periods; take the value by back-reference per the body template, without truncating at the first period.
 */
function announcements(request: ProviderRequest): Announced[] {
  const found: Announced[] = [];
  const pattern = /# Language\nAlways respond in (.+?)\. Use \1 for all explanations/g;
  visitStrings(request, (value, role) => {
    for (const match of value.matchAll(pattern)) found.push({ language: match[1]!, role });
  });
  return found;
}

function countCleared(request: ProviderRequest): number {
  let count = 0;
  visitStrings(request, (value) => {
    count += value.split(CLEARED).length - 1;
  });
  return count;
}

function expectStrictPrefix(previous: ProviderRequest, next: ProviderRequest, label: string) {
  expect(stripCacheControl(next.system)).toEqual(stripCacheControl(previous.system));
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
  const content = (message as { content?: unknown } | undefined)?.content;
  return typeof content === "string"
    ? [{ type: "text", text: content }]
    : ((content as unknown[]) ?? []);
}

function stripCacheControl<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value ?? null, (key, inner) => (key === "cache_control" ? undefined : inner)),
  ) as T;
}

/** The part id of the language announcement in the session (the persisted reminder part carries metadata.source). */
function languagePartIds(sessionId: string): string[] {
  // Node SQLite provides only a synchronous API; read-only on the isolated E2E DB, without rewriting the running session.
  const db = new DatabaseSync(
    join(getE2EAppDataPaths().homeDir, ".spark", "cli", "db", "db.sqlite"),
    { readOnly: true },
  );
  try {
    return db
      .prepare("select id, data from part where session_id = ?")
      .all(sessionId)
      .filter((part) => JSON.parse(String(part.data)).metadata?.source === "language")
      .map((part) => String(part.id));
  } finally {
    db.close();
  }
}

function artifactPath(name: string): string {
  return join(process.env.SPARK_E2E_ARTIFACT_DIR ?? join(process.cwd(), ".e2e-artifacts"), name);
}
