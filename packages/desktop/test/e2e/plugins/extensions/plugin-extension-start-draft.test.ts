// PLM-EXT-H2: the extension opens a prefilled draft via workbench.startDraft (docs/plugins/extension-host.md §18.1 H2, §18.4 GitLab step 3).
// Isolated HOME: the pure-JS fixture extension e2e-ext-draft (test/e2e/fixtures/fs/plugins/plugin-extension-start-draft/) is loaded via
// plugins.dirs. The composer.status entry draft executes a command on click, and the command calls ctx.workbench.startDraft.
// Assertions: the new draft's input box is prefilled with text, nothing is sent (no user message, the text stays in the input box), and the task list has no new task;
// passing a workspace explicitly the second time behaves the same; overlong and blank text report invalid-input. No model needed.
// Runtime evidence: Main logs ([extensions] / [extension-slots] / the fixture's E2E_START_DRAFT*), input box and task list DOM.
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { DEFAULT_WORKSPACE, clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import {
  clickSlot,
  createExtensionLog,
  waitForSlot,
  writePluginDirsConfig,
} from "#e2e/helpers/extension-host-views";
import {
  getV4ComposerText,
  getV4Messages,
  prepareV4ConversationE2E,
  setV4ComposerText,
} from "#e2e/helpers/v4-conversation";
import {
  capturePluginManualReview,
  requirePluginManualReview,
  setPluginPresentation,
} from "#e2e/helpers/plugin-management-lifecycle";

const CASE_ID = "PLM-EXT-H2";
// WDIO runs with packages/desktop as cwd; paths resolve against cwd and stay valid after the spec is promoted and moved.
const FIXTURE_ROOT = resolve(
  process.cwd(),
  "test/e2e/fixtures/fs/plugins/plugin-extension-start-draft",
);
const PLUGIN = "e2e-ext-draft";
const PLUGIN_ID = `${PLUGIN}@inline`;
const SLOT_ITEM = `${PLUGIN_ID}/draft`;
const DRAFT_TEXT =
  "E2E_START_DRAFT review https://gitlab.example.com/group/project/-/merge_requests/7";

const evidence: Record<string, unknown> = {};
const log = createExtensionLog();

async function seedFixture(): Promise<void> {
  const target = join(getE2EAppDataPaths().homeDir, "fixtures", "extension-start-draft");
  await mkdir(target, { recursive: true });
  await cp(join(FIXTURE_ROOT, PLUGIN), join(target, PLUGIN), { recursive: true, force: true });
  await writePluginDirsConfig([join(target, PLUGIN)], [PLUGIN_ID]);
}

/** Number of task rows in the task list (drafts are not listed; a task appears only after sending). */
async function countTaskItems(): Promise<number> {
  return browser.execute(() => document.querySelectorAll('[data-testid^="task-item-"]').length);
}

async function waitForComposerText(expected: string, message: string): Promise<void> {
  let latest: string | null = null;
  await browser.waitUntil(
    async () => {
      latest = await getV4ComposerText();
      return latest === expected;
    },
    { timeout: 30000, interval: 300, timeoutMsg: `${message}: ${JSON.stringify(latest)}` },
  );
}

describe("PLM-EXT-H2 workbench.startDraft 开预填草稿", () => {
  after(async () => {
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR ?? process.cwd(), "plm-ext-h2-evidence.json"),
      JSON.stringify(evidence, null, 2),
    ).catch(() => undefined);
    await clearAppData();
  });

  it("命令开出预填草稿：不发送、不新建任务；入参不合规时报 invalid-input", async function () {
    this.timeout(600000);
    requirePluginManualReview();
    await seedFixture();
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: () => log.mark(),
    });
    await prepareV4ConversationE2E();
    await setPluginPresentation({ locale: "zh-CN", theme: "zai-light", width: 1400, height: 900 });

    await waitForSlot(SLOT_ITEM, (slot) => slot.text.includes("E2E draft"), "draft slot");
    await setV4ComposerText("");
    const tasksBefore = await countTaskItems();
    evidence.tasksBefore = tasksBefore;

    // (a) Current workspace: the input box is prefilled with text, nothing is sent, the task list is unchanged.
    const linesBeforeFirst = (await log.lines()).length;
    await clickSlot(SLOT_ITEM);
    evidence.firstLog = await log.waitFor(
      (line) => line.includes("E2E_START_DRAFT ") && line.includes("click=1"),
      "the first startDraft call should finish",
    );
    expect(String(evidence.firstLog)).toContain("E2E_START_DRAFT ok click=1 workspace=current");
    await waitForComposerText(`${DRAFT_TEXT} (click 1)`, "the new draft should be prefilled");
    evidence.firstWindowLogs = (await log.lines())
      .slice(linesBeforeFirst)
      .filter((line) => line.includes("workbench.startDraft"));
    expect(JSON.stringify(evidence.firstWindowLogs)).toContain(
      `workbench.startDraft acked plugin=${PLUGIN_ID} ok=true`,
    );
    // The logs do not carry the text itself.
    expect(JSON.stringify(evidence.firstWindowLogs)).not.toContain("E2E_START_DRAFT review");
    expect(await getV4Messages("user")).toEqual([]);
    expect(await countTaskItems()).toBe(tasksBefore);
    await capturePluginManualReview(CASE_ID, "draft-prefilled-zh-CN-zai-light");

    // (b) Invalid input: overlong and blank both report invalid-input inside the extension process, and the input box is unchanged.
    evidence.tooLongLog = await log.waitFor(
      (line) => line.includes("E2E_START_DRAFT_INVALID too-long"),
      "the too-long text should be rejected",
    );
    expect(String(evidence.tooLongLog)).toContain("code=invalid-input");
    evidence.blankLog = await log.waitFor(
      (line) => line.includes("E2E_START_DRAFT_INVALID blank"),
      "the blank text should be rejected",
    );
    expect(String(evidence.blankLog)).toContain("code=invalid-input");
    expect(await getV4ComposerText()).toBe(`${DRAFT_TEXT} (click 1)`);

    // (c) Pass a workspace explicitly (the command scope's workspace): same prefill, no send.
    await setV4ComposerText("");
    await clickSlot(SLOT_ITEM);
    evidence.secondLog = await log.waitFor(
      (line) => line.includes("E2E_START_DRAFT ") && line.includes("click=2"),
      "the second startDraft call should finish",
    );
    expect(String(evidence.secondLog)).toContain("E2E_START_DRAFT ok click=2 workspace=explicit");
    await waitForComposerText(
      `${DRAFT_TEXT} (click 2)`,
      "the explicit-workspace draft should be prefilled",
    );
    expect(await getV4Messages("user")).toEqual([]);
    expect(await countTaskItems()).toBe(tasksBefore);
    evidence.tasksAfter = await countTaskItems();
    await setPluginPresentation({ locale: "en-US", theme: "zai-dark", width: 1400, height: 900 });
    await capturePluginManualReview(CASE_ID, "draft-prefilled-en-US-zai-dark");
  });
});
