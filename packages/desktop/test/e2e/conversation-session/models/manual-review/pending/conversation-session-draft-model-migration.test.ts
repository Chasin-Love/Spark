// DMM: draft model migration driven by server-side rules; for the spec see docs/chat/draft-model-migration.md.
// Rules are delivered through the local client/configs fixture; the Provider goes through case-local replay, and the model field of the upstream request is asserted.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  TID_CHAT_MODEL_GUIDE,
  TID_CHAT_MODEL_GUIDE_DISMISS,
  TID_CHAT_MODEL_SELECT_TRIGGER,
  TID_V4_COMPOSER,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  DEFAULT_WORKSPACE,
  pinE2ELocale,
  seedSettings,
} from "#e2e/helpers/desktop-app";
import { startHelpConfigFixture } from "#e2e/helpers/help-client-config-fixture";
import { startConversationModelProviderReplayServer } from "#e2e/helpers/model-provider-replay";
import { seedReplayProvider } from "#e2e/helpers/model-provider-restart";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import {
  assertUpstreamRequestCapture,
  waitForUpstreamNetworkCapture,
} from "#e2e/helpers/upstream-capture";
import {
  clickV4Send,
  getV4ComposerText,
  getV4ModelConfig,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  sendV4PromptAndWaitAccepted,
  setV4ComposerText,
  switchV4Model,
  waitForV4ComposerText,
} from "#e2e/helpers/v4-conversation";

const CASE_NAME = "conversation-session-draft-model-migration";
// Same as the default ID when the user creates from the official template; Provider ownership is determined by templateId and is not guessed by ID.
const OFFICIAL_PROVIDER_ID = "bigmodel-standard-api";
const CUSTOM_PROVIDER_ID = "e2e-dmm-custom";
// Use a neutral name for the model: the test is exported with the open source, and no real unreleased or migration plan may appear.
const SOURCE_MODEL = "e2e-dmm-model-a";
const TARGET_MODEL = "e2e-dmm-model-b";
const REASONING = "disabled";
const TASK_SCOPE_KEY = JSON.stringify(["desktop", "local", null]);
const NOTICE_KEY = "spark-draft-model-migration-notice:v1";
// The server delivers a 60-second refresh interval; wait slightly longer than it, so the ClientConfigService snapshot expires.
const REFRESH_INTERVAL_SECONDS = 60;
const REFRESH_WAIT_MS = (REFRESH_INTERVAL_SECONDS + 2) * 1000;
const EVIDENCE_DIR = join(
  process.env.SPARK_E2E_ARTIFACT_DIR ?? join(process.cwd(), ".e2e-artifacts"),
  CASE_NAME,
);

type ReplayServer = Awaited<ReturnType<typeof startConversationModelProviderReplayServer>>;
type ConfigFixture = Awaited<ReturnType<typeof startHelpConfigFixture>>;

let replay: ReplayServer | null = null;
let control: ConfigFixture | null = null;

// The bubble copy comes only from the server notice; the curly braces are used to confirm the copy is shown verbatim, with no placeholder substitution.
const NOTICE_ZH_CN = "E2E 草稿模型已切换为 e2e-dmm-model-b {toModel}";
const NOTICE_ZH = "E2E 同语种文案：草稿模型已切换";
const NOTICE_EN = "E2E draft model switched to e2e-dmm-model-b";
const NOTICE_EN_LONG =
  `E2E long notice: ${"the draft model now follows the latest server rule. ".repeat(4)}`.trim();

type Notice = Record<string, string>;

function clientConfigs(revision?: number, notice?: Notice) {
  return {
    clientConfigRefreshIntervalSeconds: REFRESH_INTERVAL_SECONDS,
    ...(revision
      ? {
          draftModelMigration: {
            revision,
            targetModelId: TARGET_MODEL,
            sourceModelIds: [SOURCE_MODEL],
            ...(notice ? { notice } : {}),
          },
        }
      : {}),
  };
}

const recentKey = (scopeKey: string) => `spark-composer-recent:v2:${scopeKey}`;
const markerKey = (scopeKey: string) => `spark-draft-model-migration:v1:${scopeKey}`;
const rootDraftKey = (scopeKey: string) => `spark-v4-composer-project-drafts:v1:${scopeKey}`;
const guide = () => $(`[data-testid="${TID_CHAT_MODEL_GUIDE}"]`);
const INFLIGHT_PROMPT = "E2E_DMM_INFLIGHT_SEND 请回复固定内容。";

type StoredRootDraft = { text?: string; modelSelection?: { modelId?: string } };

function readStorage(key: string): Promise<unknown> {
  return browser.execute((storageKey) => {
    const raw = window.localStorage.getItem(storageKey);
    return raw ? (JSON.parse(raw) as unknown) : null;
  }, key);
}

async function writeRecent(scopeKey: string, providerId: string, modelId: string, mode: string) {
  await browser.execute(
    (key, value) => window.localStorage.setItem(key, JSON.stringify(value)),
    recentKey(scopeKey),
    {
      modelSelection: { providerId, modelId, options: { reasoningLevel: REASONING } },
      mode,
      order: 1,
    },
  );
}

async function readProjectScopeKey(): Promise<string> {
  const projectId = await browser.execute((workspacePath) => {
    const state = (
      window as Window & {
        __forgeSessionStoreE2E?: {
          getState(): { workspaces: Record<string, { draftProjectId?: string | null }> };
        };
      }
    ).__forgeSessionStoreE2E?.getState().workspaces[workspacePath];
    return state?.draftProjectId ?? null;
  }, DEFAULT_WORKSPACE);
  if (!projectId) throw new Error("默认项目草稿没有项目归属，无法计算 Recent 作用域");
  return JSON.stringify(["desktop", "local", projectId]);
}

async function startTaskDraft() {
  const button = $('[data-testid="virtual-project-new-task"]');
  await $('[data-testid="conversation-section"]').moveTo();
  await button.waitForDisplayed();
  await button.click();
  await browser.waitUntil(
    async () =>
      (await getV4PaneSnapshot()).sessionId === "draft" &&
      (await browser.execute((pendingKey) => {
        const w = window as unknown as {
          __forgeTabStoreE2E: { getState(): { activeWorkspacePath: string } };
        };
        const pending = JSON.parse(localStorage.getItem(pendingKey) ?? "null");
        return Boolean(
          pending?.workspacePath &&
          pending.workspacePath === w.__forgeTabStoreE2E.getState().activeWorkspacePath,
        );
      }, `spark-pending-task-draft:v1:${TASK_SCOPE_KEY}`)),
    { timeout: 30_000, timeoutMsg: "任务分区草稿没有就绪" },
  );
}

async function waitForComposerModel(providerId: string, modelId: string, message: string) {
  let latest = await getV4ModelConfig();
  await browser
    .waitUntil(
      async () => {
        latest = await getV4ModelConfig();
        return latest.provider === providerId && latest.model === modelId;
      },
      { timeout: 30_000 },
    )
    .catch((error: unknown) => {
      throw new Error(`${message}: ${JSON.stringify(latest)}`, { cause: error });
    });
}

async function waitForStorage(
  key: string,
  predicate: (value: unknown) => boolean,
  message: string,
) {
  let latest: unknown = null;
  await browser
    .waitUntil(
      async () => {
        latest = await readStorage(key);
        return predicate(latest);
      },
      { timeout: 15_000 },
    )
    .catch((error: unknown) => {
      throw new Error(`${message}: ${JSON.stringify(latest)}`, { cause: error });
    });
}

function waitForMarker(scopeKey: string, source: "recent" | "rootDraft", revision: number) {
  return waitForStorage(
    markerKey(scopeKey),
    (value) => (value as Record<string, unknown> | null)?.[source] === revision,
    `${scopeKey} 的 ${source} 迁移标记没有成为 ${revision}`,
  );
}

async function readRootDraftMarker(scopeKey: string) {
  return ((await readStorage(markerKey(scopeKey))) as { rootDraft?: unknown } | null)?.rootDraft;
}

async function expectNoGuide(noticeRevision: number) {
  // The prompt marker is written only when the bubble shows; the marker unchanged and the bubble absent means no prompt this time.
  expect(await readStorage(NOTICE_KEY)).toEqual({ revision: noticeRevision });
  expect(await guide().isExisting()).toBe(false);
}

async function expectGuide(noticeRevision: number, expectedText: string) {
  await guide().waitForDisplayed({ timeout: 15_000 });
  expect((await guide().getText()).trim()).toBe(expectedText);
  await waitForStorage(
    NOTICE_KEY,
    (value) => (value as { revision?: unknown } | null)?.revision === noticeRevision,
    "气泡显示后没有写入提示标记",
  );
  await capture(`guide-r${noticeRevision}`);
}

async function expectGuideAndDismiss(noticeRevision: number, text: string) {
  await expectGuide(noticeRevision, text);
  await $(`[data-testid="${TID_CHAT_MODEL_GUIDE_DISMISS}"]`).click();
  await guide().waitForDisplayed({ reverse: true, timeout: 10_000 });
}

async function expectGuideLayout(options: { wrapped: boolean }) {
  const layout = await browser.execute(
    (guideTestId, triggerTestId, composerTestId) => {
      // Radix Tooltip also renders a hidden copy with role=tooltip; measure only the one actually displayed.
      const guide = Array.from(
        document.querySelectorAll<HTMLElement>(`[data-testid="${guideTestId}"]`),
      ).find((element) => !element.closest('[role="tooltip"]'));
      const bubble = guide?.closest<HTMLElement>('[data-slot="tooltip-content"]');
      const trigger = Array.from(
        document.querySelectorAll<HTMLElement>(`[data-testid="${triggerTestId}"]`),
      ).find((element) => element.getClientRects().length > 0);
      const composer = trigger?.closest<HTMLElement>(`[data-testid="${composerTestId}"]`);
      const text = guide?.firstElementChild as HTMLElement | null | undefined;
      if (!bubble || !trigger || !composer || !text) return null;
      const box = (element: Element) => {
        const rect = element.getBoundingClientRect();
        return { left: rect.left, right: rect.right, height: rect.height };
      };
      return {
        bubble: box(bubble),
        trigger: box(trigger),
        composer: box(composer),
        textHeight: text.getBoundingClientRect().height,
        // When line-height is normal, estimate the single-line height as 1.2 times the font size.
        lineHeight:
          Number.parseFloat(getComputedStyle(text).lineHeight) ||
          Number.parseFloat(getComputedStyle(text).fontSize) * 1.2,
        viewport: window.innerWidth,
      };
    },
    TID_CHAT_MODEL_GUIDE,
    TID_CHAT_MODEL_SELECT_TRIGGER,
    TID_V4_COMPOSER,
  );
  if (!layout) throw new Error("没有找到气泡、模型按钮或输入框");
  const detail = JSON.stringify(layout);
  // The desktop input box is wide enough: the right edge aligns with the model button, expanding toward the inside of the input area, without crossing the input box.
  expect(Math.abs(layout.bubble.right - layout.trigger.right)).toBeLessThanOrEqual(1);
  expect(layout.bubble.right).toBeLessThanOrEqual(layout.composer.right + 0.5);
  expect(layout.bubble.left).toBeGreaterThanOrEqual(layout.composer.left - 0.5);
  expect(layout.bubble.left).toBeGreaterThanOrEqual(8 - 0.5);
  expect(layout.bubble.right).toBeLessThanOrEqual(layout.viewport - 8 + 0.5);
  if (options.wrapped && layout.textHeight < layout.lineHeight * 2 - 1)
    throw new Error(`长文案没有换行: ${detail}`);
}

async function sendAndExpectModel(marker: string, modelId: string) {
  const prompt = `${marker} 请回复固定内容。`;
  await sendV4PromptAndWaitAccepted(prompt, marker, `${marker} 没有被接纳`);
  const record = await waitForUpstreamNetworkCapture(marker);
  assertUpstreamRequestCapture(record, { expectedText: marker, model: modelId });
}

async function capture(step: string) {
  await mkdir(EVIDENCE_DIR, { recursive: true });
  // The draft body, the pending task directory and the migration marker are kept together, so that on failure the judgment and the persistence result can be compared.
  const storage = await browser.execute(() =>
    Object.fromEntries(
      Object.entries(window.localStorage).filter(
        ([key]) =>
          key.startsWith("forge-composer-recent:") ||
          key.startsWith("forge-draft-model") ||
          key.startsWith("forge-v4-composer-") ||
          key.startsWith("forge-pending-task-draft:"),
      ),
    ),
  );
  await writeFile(
    join(EVIDENCE_DIR, `${step}.json`),
    JSON.stringify(
      {
        composer: await getV4ModelConfig(),
        composerText: await getV4ComposerText(),
        pane: await getV4PaneSnapshot(),
        storage,
      },
      null,
      2,
    ),
  );
  await browser.saveScreenshot(join(EVIDENCE_DIR, `${step}.png`));
}

async function restartWithConfigs(configs: Record<string, unknown>) {
  control!.setClientConfigs(configs);
  // The ClientConfigService snapshot lives only in the process; after a restart the first read directly gets the fixture's current config.
  await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE);
}

describe("草稿模型迁移（服务端规则）", () => {
  before(async () => {
    replay = await startConversationModelProviderReplayServer(CASE_NAME);
    control = await startHelpConfigFixture({});
    control.setClientConfigs(clientConfigs(1, { "zh-CN": NOTICE_ZH_CN }));
  });

  after(async () => {
    await clearAppData();
    await replay?.stop();
    await control?.close();
    replay = null;
    control = null;
  });

  it("DMM-01~08、DMM-11~13：官方 Provider 草稿与默认值按规则迁移一次，气泡只用服务端文案、每个版本只弹一次", async function () {
    this.timeout(900_000);
    await prepareV4ConversationE2E({ skipProvider: true });
    await startDraftFromProject(DEFAULT_WORKSPACE);
    const projectScopeKey = await readProjectScopeKey();
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: async () => {
        await seedReplayProvider({
          id: OFFICIAL_PROVIDER_ID,
          templateId: OFFICIAL_PROVIDER_ID,
          name: "BigModel API",
          models: [TARGET_MODEL, SOURCE_MODEL],
        });
        await seedReplayProvider({
          id: CUSTOM_PROVIDER_ID,
          name: "Custom Provider",
          models: [TARGET_MODEL, SOURCE_MODEL],
        });
        await seedSettings({ sparkEndpointOrigin: control!.origin });
      },
    });
    // The rules have only Chinese copy; on an English system a successful migration would not show a bubble either, so pin the app language before triggering the migration.
    await pinE2ELocale("zh-CN");
    // Recent exists only in the renderer localStorage; write the seed first, and then open the scope that needs to be judged.
    await writeRecent(projectScopeKey, OFFICIAL_PROVIDER_ID, SOURCE_MODEL, "edit");
    await writeRecent(TASK_SCOPE_KEY, CUSTOM_PROVIDER_ID, SOURCE_MODEL, "build");

    // DMM-03: a same-named model of a fully custom Provider is not migrated, but the record is already judged.
    await startTaskDraft();
    await waitForComposerModel(CUSTOM_PROVIDER_ID, SOURCE_MODEL, "DMM-03 自定义 Provider 被迁移");
    await waitForMarker(TASK_SCOPE_KEY, "recent", 1);
    expect(await readStorage(NOTICE_KEY)).toBeNull();
    expect(await guide().isExisting()).toBe(false);
    await capture("dmm-03-custom-settled");

    // DMM-01: the official template Provider's Recent migrates to the target model, a bubble pops up, and the first send uses the target model.
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, TARGET_MODEL, "DMM-01 草稿没有迁移");
    await expectGuide(1, NOTICE_ZH_CN);
    await expectGuideLayout({ wrapped: false });
    expect(await readStorage(recentKey(projectScopeKey))).toEqual({
      modelSelection: {
        providerId: OFFICIAL_PROVIDER_ID,
        modelId: TARGET_MODEL,
        options: { reasoningLevel: REASONING },
      },
      mode: "edit",
      order: 1,
    });
    await waitForMarker(projectScopeKey, "recent", 1);
    // Send without closing the bubble (not via a pointer): the bubble has already been shown, and must not pop up again when returning to a new draft in the same project.
    await sendAndExpectModel("E2E_DMM_FIRST_SEND", TARGET_MODEL);
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, TARGET_MODEL, "项目 Recent 应为首发模型");
    await expectNoGuide(1);

    // DMM-04 + DMM-02: the text draft in the task partition also migrates, the body is kept; the bubble has already popped up, and no prompt again.
    await startTaskDraft();
    await waitForComposerModel(CUSTOM_PROVIDER_ID, SOURCE_MODEL, "任务分区 Recent 不应变化");
    await switchV4Model(OFFICIAL_PROVIDER_ID, SOURCE_MODEL, "");
    await setV4ComposerText("DMM04 文字草稿正文");
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, TARGET_MODEL, "项目 Recent 应为首发模型");
    await startTaskDraft();
    await waitForV4ComposerText("DMM04 文字草稿正文", "DMM-04 文字草稿没有恢复");
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, TARGET_MODEL, "DMM-04 文字草稿没有迁移");
    await waitForMarker(TASK_SCOPE_KEY, "rootDraft", 1);
    await expectNoGuide(1);
    await capture("dmm-04-root-draft-migrated");

    // DMM-05: after migration the user switches back to the source model and sends, and the same rule version no longer migrates.
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, TARGET_MODEL, "项目草稿应为目标模型");
    await capture("dmm-05-left-task-draft");
    await switchV4Model(OFFICIAL_PROVIDER_ID, SOURCE_MODEL, "");
    await sendAndExpectModel("E2E_DMM_SOURCE_SEND", SOURCE_MODEL);
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, SOURCE_MODEL, "DMM-05 用户选择被再次迁移");
    await waitForMarker(projectScopeKey, "recent", 1);
    await expectNoGuide(1);

    // DMM-06: the rules go up to r2, and after the server interval expires the next open migrates once more and pops the bubble once more.
    // The Chinese UI has only zh copy: take it by the same language.
    control!.setClientConfigs(clientConfigs(2, { zh: NOTICE_ZH }));
    await browser.pause(REFRESH_WAIT_MS);
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, TARGET_MODEL, "DMM-06 新规则没有生效");
    await waitForMarker(projectScopeKey, "recent", 2);
    await expectGuideAndDismiss(2, NOTICE_ZH);

    // DMM-07: when the snapshot is expired and the API hangs, the judgment completes with the old snapshot within 3 seconds, and the UI is not blocked.
    await browser.pause(REFRESH_WAIT_MS);
    const releaseResponses = control!.holdResponses();
    try {
      const openedAt = Date.now();
      await startTaskDraft();
      await waitForMarker(TASK_SCOPE_KEY, "rootDraft", 2);
      // The old snapshot waits at most 3 seconds; after navigation and polling are deducted from the 10-second cap, it can still be told apart from the 15-second request timeout.
      const elapsedMs = Date.now() - openedAt;
      console.log(`[DMM-07] 接口挂起时判定耗时 ${elapsedMs}ms`);
      expect(elapsedMs).toBeLessThan(10_000);
      await capture("dmm-07-opened");
      await waitForComposerModel(OFFICIAL_PROVIDER_ID, TARGET_MODEL, "DMM-07 草稿模型异常");
      await waitForV4ComposerText("DMM04 文字草稿正文", "DMM-07 文字草稿丢失");
      await capture("dmm-07-stale-snapshot");
    } finally {
      releaseResponses();
    }

    // DMM-08: deleting the rules or a smaller revision both stop migrating, and an already migrated result is not rolled back.
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, TARGET_MODEL, "项目草稿应为目标模型");
    await switchV4Model(OFFICIAL_PROVIDER_ID, SOURCE_MODEL, "");
    await sendAndExpectModel("E2E_DMM_RULE_REMOVED", SOURCE_MODEL);
    await restartWithConfigs(clientConfigs());
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, SOURCE_MODEL, "DMM-08 规则删除后仍迁移");
    await waitForMarker(projectScopeKey, "recent", 2);
    await expectNoGuide(2);
    await restartWithConfigs(clientConfigs(1));
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, SOURCE_MODEL, "DMM-08 低版本规则仍迁移");
    await waitForMarker(projectScopeKey, "recent", 2);
    await expectNoGuide(2);
    await capture("dmm-08-rule-removed-and-downgraded");

    // Visual: run the same flow once more under the light theme and in English (r3), keeping the bubble screenshot for manual inspection.
    await restartWithConfigs(clientConfigs(3, { "zh-CN": NOTICE_ZH_CN, "en-US": NOTICE_EN }));
    await pinE2ELocale("en-US");
    await browser.execute((theme) => {
      const actions = (
        window as typeof window & { __testActions?: { setTheme?: (value: string) => void } }
      ).__testActions;
      if (!actions?.setTheme) throw new Error("缺少主题测试入口");
      actions.setTheme(theme);
    }, "zai-light");
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, TARGET_MODEL, "r3 规则没有生效");
    await expectGuideAndDismiss(3, NOTICE_EN);

    // DMM-11: the rules arrive only in the middle of the first send. The draft has been handed to sending, so this open no longer migrates and writes no marker;
    // the new session keeps the source model at send time, and the next new draft then migrates by the rules and pops the bubble once.
    await switchV4Model(OFFICIAL_PROVIDER_ID, SOURCE_MODEL, "");
    await setV4ComposerText(INFLIGHT_PROMPT);
    // A restart ends the renderer; first wait for the text draft (source model) to be persisted, and after the restart this open restores from it.
    await waitForStorage(
      rootDraftKey(projectScopeKey),
      (value) => {
        const draft = (value as { scopes?: Record<string, StoredRootDraft> } | null)?.scopes
          ?.__draft__;
        return draft?.text === INFLIGHT_PROMPT && draft.modelSelection?.modelId === SOURCE_MODEL;
      },
      "DMM-11 文字草稿没有落盘",
    );
    control!.setClientConfigs(clientConfigs(4, { "en-US": NOTICE_EN }));
    // After the restart the cache is empty, and the hung response keeps this open from getting the rules until the first send has already started.
    const releaseRule = control!.holdResponses();
    try {
      await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE);
      await startDraftFromProject(DEFAULT_WORKSPACE);
      await waitForV4ComposerText(INFLIGHT_PROMPT, "DMM-11 文字草稿没有恢复", 30_000);
      await waitForComposerModel(OFFICIAL_PROVIDER_ID, SOURCE_MODEL, "DMM-11 规则未到达时被迁移");
      await clickV4Send();
      releaseRule();
      const record = await waitForUpstreamNetworkCapture("E2E_DMM_INFLIGHT_SEND");
      assertUpstreamRequestCapture(record, {
        expectedText: "E2E_DMM_INFLIGHT_SEND",
        model: SOURCE_MODEL,
      });
      // A migration while the first send is in flight can only happen before the pane switches to the formal session; reading after the switch is enough to judge.
      await browser.waitUntil(async () => (await getV4PaneSnapshot()).sessionId !== "draft", {
        timeout: 30_000,
        timeoutMsg: "DMM-11 首发没有切到正式会话",
      });
      await waitForComposerModel(OFFICIAL_PROVIDER_ID, SOURCE_MODEL, "DMM-11 新会话被换成目标模型");
      await capture("dmm-11-inflight-send");
    } finally {
      releaseRule();
    }
    expect(await readRootDraftMarker(projectScopeKey)).not.toBe(4);
    await waitForStorage(
      recentKey(projectScopeKey),
      (value) =>
        (value as { modelSelection?: { modelId?: string } } | null)?.modelSelection?.modelId ===
        SOURCE_MODEL,
      "DMM-11 首发回执没有把 Recent 写为源模型",
    );
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, TARGET_MODEL, "DMM-11 下次打开没有迁移");
    await waitForMarker(projectScopeKey, "recent", 4);
    await expectGuideAndDismiss(4, NOTICE_EN);
    expect(await readRootDraftMarker(projectScopeKey)).not.toBe(4);

    // DMM-12: an entry whose copy exists only in a language that is neither the current language, the same language, nor English: migrates as usual, with no bubble and no bubble marker.
    // Recent is written back to the source model before the restart, and after the restart, both the restored draft and the reopened draft migrate by r5.
    await writeRecent(projectScopeKey, OFFICIAL_PROVIDER_ID, SOURCE_MODEL, "build");
    await restartWithConfigs(clientConfigs(5, { "ja-JP": "E2E 下書きモデルを切り替えました" }));
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, TARGET_MODEL, "DMM-12 没有文案时也应迁移");
    await waitForMarker(projectScopeKey, "recent", 5);
    // The judgment and the bubble suspension complete in the same round; wait a moment and then confirm the bubble really did not appear.
    await browser.pause(1500);
    await expectNoGuide(4);
    await capture("dmm-12-no-notice");

    // DMM-13: Chinese UI, where zh-CN containing a newline and ko-KR exceeding 256 characters are both dropped, falling back to the English long copy;
    // the long copy wraps automatically, the bubble's right edge aligns with the button, does not exceed the input box, and is at least 8px from the viewport.
    await pinE2ELocale("zh-CN");
    await writeRecent(projectScopeKey, OFFICIAL_PROVIDER_ID, SOURCE_MODEL, "build");
    await restartWithConfigs(
      clientConfigs(6, {
        "zh-CN": "E2E 含\n换行的文案",
        "ko-KR": "가".repeat(257),
        "en-US": NOTICE_EN_LONG,
      }),
    );
    await pinE2ELocale("zh-CN");
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await waitForComposerModel(OFFICIAL_PROVIDER_ID, TARGET_MODEL, "DMM-13 没有迁移");
    await waitForMarker(projectScopeKey, "recent", 6);
    await expectGuide(6, NOTICE_EN_LONG);
    await expectGuideLayout({ wrapped: true });
    await $(`[data-testid="${TID_CHAT_MODEL_GUIDE_DISMISS}"]`).click();
    await guide().waitForDisplayed({ reverse: true, timeout: 10_000 });
  });
});
