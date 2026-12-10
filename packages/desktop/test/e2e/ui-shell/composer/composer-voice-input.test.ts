import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  TID_SETTINGS_BACK_BUTTON,
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  TID_V4_COMPOSER_INPUT,
  TID_V4_COMPOSER_SEND,
  TID_V4_COMPOSER_VOICE_INPUT,
  TID_V4_COMPOSER_VOICE_PERMISSION_GUIDE,
  TID_V4_COMPOSER_VOICE_PERMISSION_OPEN_SETTINGS,
  TID_V4_COMPOSER_VOICE_PERMISSION_REAUTHORIZE,
  TID_V4_COMPOSER_VOICE_PERMISSION_RELAUNCH,
  TID_V4_COMPOSER_VOICE_WAVEFORM,
  testId,
} from "@spark/shared/test-ids";
import {
  clickTestIdByDom,
  readSettings,
  seedSettings,
  waitForDefaultWorkspaceReady,
} from "#e2e/helpers/desktop-app";
import {
  startAsrFrameDroppingProxy,
  type AsrMockScenario,
  type AsrMockSession,
} from "#e2e/helpers/asr-mock-server";
import { reloadElectronSessionSafely } from "#e2e/helpers/e2e-electron-reload";
import {
  clickV4Send,
  denyV4PermissionWithFeedback,
  hasV4PermissionDialog,
  getV4Messages,
  getV4PaneSnapshot,
  pasteV4ComposerFileAttachment,
  waitForV4RowAttachments,
  selectV4TaskById,
  sendV4Prompt,
  setV4ComposerText,
  startNewV4Draft,
  switchV4Mode,
  waitForV4Pane,
  waitForV4PermissionDialogInComposerDock,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";
import { getToastMessages, waitForToastContaining } from "#e2e/helpers/conversation-session-toast";

// Spec: docs/chat/composer-voice-input.md. The microphone is provided by wdio appArgs' Chromium fake device (a continuous sine tone).

type LexicalInputE2EElement = HTMLElement & {
  __forgeLexicalInputE2E?: {
    getText: () => string;
    focus: () => void;
    setText: (text: string) => void;
  };
};

const PREFIX = "前缀";

const byId = (id: string) => $(`[data-testid="${id}"]`);

// The double is started by wdio beforeSession before Electron launches (prepareVoiceInputFixture).
function mockOrigin(): string {
  const value = process.env.SPARK_E2E_ASR_MOCK_URL;
  if (!value) throw new Error("缺少语音输入 ASR 替身");
  return value;
}

async function resetMock(scenario: AsrMockScenario) {
  await fetch(`${mockOrigin()}/__e2e/asr/reset`, {
    method: "POST",
    body: JSON.stringify(scenario),
  });
}

async function mockState(): Promise<{
  ticketRequests: Array<{ authorization?: string; body: string }>;
  sessions: AsrMockSession[];
}> {
  return (await (await fetch(`${mockOrigin()}/__e2e/asr/state`)).json()) as never;
}

async function voiceState(): Promise<string | null> {
  const button = await byId(TID_V4_COMPOSER_VOICE_INPUT);
  return (await button.isExisting()) ? button.getAttribute("data-voice-state") : null;
}

async function waitForVoiceState(state: string, timeoutMsg: string) {
  await browser.waitUntil(async () => (await voiceState()) === state, {
    timeout: 15_000,
    timeoutMsg: `${timeoutMsg}; latest=${await voiceState()}`,
  });
}

async function editorText(): Promise<string> {
  return browser.execute((id) => {
    const root = document.querySelector<LexicalInputE2EElement>(`[data-testid="${id}"]`);
    return root?.__forgeLexicalInputE2E?.getText() ?? "";
  }, TID_V4_COMPOSER_INPUT);
}

/** Each case starts from a fixed draft, cursor at the end, input box focused. */
async function resetEditor() {
  await browser.execute(
    (id, text) => {
      const bridge = document.querySelector<LexicalInputE2EElement>(
        `[data-testid="${id}"]`,
      )?.__forgeLexicalInputE2E;
      bridge?.setText(text);
      bridge?.focus();
    },
    TID_V4_COMPOSER_INPUT,
    PREFIX,
  );
  await browser.waitUntil(async () => (await editorText()) === PREFIX, {
    timeout: 5_000,
    timeoutMsg: "没有重置输入框",
  });
}

async function waitForEditorText(expected: string, timeoutMsg: string) {
  await browser.waitUntil(async () => (await editorText()) === expected, {
    timeout: 10_000,
    timeoutMsg: `${timeoutMsg}; latest=${JSON.stringify(await editorText())}`,
  });
}

async function runtimeLogText(): Promise<string> {
  const logs = await browser.electron.execute(() => process.env.SPARK_E2E_RUNTIME_LOG_DIR);
  if (!logs) throw new Error("缺少 worker 运行时日志目录");
  const names = (await readdir(logs)).filter((name) => name.endsWith(".log")).sort();
  return (await Promise.all(names.map((name) => readFile(join(logs, name), "utf8")))).join("\n");
}

/** The last captured total byte count recorded by the renderer (including the flushed tail chunk), from the runtime logs. */
async function lastCapturedBytes(): Promise<number | null> {
  const text = await runtimeLogText();
  const matches = [...text.matchAll(/\[voice-input\] capture stopped .*?"bytes":(\d+)/gu)];
  return matches.length > 0 ? Number(matches.at(-1)![1]) : null;
}

/** The sent user message text in the timeline. */
async function sentUserMessages(): Promise<string[]> {
  return (await getV4Messages("user")).map((message) => message.text);
}

async function releaseHeldCompletions() {
  await fetch(`${mockOrigin()}/__e2e/asr/release`, { method: "POST" });
}

/** Send a message in a new draft, producing a real session and returning its id. */
async function createSession(seed: string): Promise<string> {
  await startNewV4Draft();
  await setV4ComposerText(seed);
  await clickV4Send();
  await waitForV4Pane(
    (snapshot) => Boolean(snapshot.sessionId) && snapshot.sessionId !== "draft",
    `发送 ${seed} 后没有生成会话`,
    30_000,
  );
  return (await getV4PaneSnapshot()).sessionId!;
}

async function mockMicrophonePermission(status: "granted" | "denied") {
  const mock = await browser.electron.mock("systemPreferences", "getMediaAccessStatus");
  await mock.mockReturnValue(status);
}

/** Click the microphone while system permission is denied, waiting for the guidance overlay to appear */
async function openPermissionGuide() {
  await (await byId(TID_V4_COMPOSER_VOICE_INPUT)).click();
  await byId(TID_V4_COMPOSER_VOICE_PERMISSION_GUIDE).waitForDisplayed({
    timeout: 5_000,
    timeoutMsg: "权限被拒后没有显示引导浮层",
  });
}

async function startRecording() {
  await (await byId(TID_V4_COMPOSER_VOICE_INPUT)).click();
  await waitForVoiceState("recording", "点击麦克风后没有进入录音状态");
}

/** Default voice input shortcut: platform main modifier + Shift + D. browser.keys goes through CDP's real input pipeline. */
async function pressVoiceShortcut() {
  const isMac = await browser.execute(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
  await browser.keys([isMac ? "Command" : "Control", "Shift", "d"]);
}

/** Platform main modifier + a single key (Command on macOS). */
async function pressPrimaryKey(key: string) {
  const isMac = await browser.execute(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
  await browser.keys([isMac ? "Command" : "Control", key]);
}

// In-task find is an inline find bar with aria-modal="false", and the input box is its only input.
async function isFindInputFocused(): Promise<boolean> {
  return browser.execute(() => {
    const active = document.activeElement;
    return active instanceof HTMLInputElement && Boolean(active.closest('[role="dialog"]'));
  });
}

async function waitForFindInputFocused() {
  await browser.waitUntil(isFindInputFocused, {
    timeout: 5_000,
    timeoutMsg: "任务内查找没有打开或查找框没有获得焦点",
  });
}

async function findInputValue(): Promise<string | null> {
  return browser.execute(
    () => document.querySelector<HTMLInputElement>('[role="dialog"] input')?.value ?? null,
  );
}

async function waitForVoiceButtonAfterRefresh() {
  await byId(TID_V4_COMPOSER_VOICE_INPUT).waitForDisplayed({
    timeout: 30_000,
    timeoutMsg: "刷新后没有显示语音输入按钮",
  });
}

async function isFocusInComposerInput(): Promise<boolean> {
  return browser.execute((id) => {
    const root = document.querySelector(`[data-testid="${id}"]`);
    return Boolean(root && document.activeElement && root.contains(document.activeElement));
  }, TID_V4_COMPOSER_INPUT);
}

describe("Composer 语音输入", () => {
  let originalSettings: Awaited<ReturnType<typeof readSettings>>;

  before(async () => {
    await waitForDefaultWorkspaceReady(30_000);
    originalSettings = await readSettings();
    await seedSettings({ locale: "zh-CN", localePreference: "zh-CN" });
    await browser.refresh();
    await waitForDefaultWorkspaceReady(30_000);
  });

  beforeEach(async () => {
    await resetMock({ kind: "normal", partial: "模拟临时", final: "你好世界" });
    await mockMicrophonePermission("granted");
    await byId(TID_V4_COMPOSER_VOICE_INPUT).waitForDisplayed({
      timeout: 15_000,
      timeoutMsg: "已登录桌面端没有显示语音输入按钮",
    });
    await resetEditor();
  });

  afterEach(async () => {
    await browser.keys("Escape");
    await browser.electron.restoreAllMocks();
  });

  after(async () => {
    await seedSettings(originalSettings);
  });

  it("VI-01: 识别结果直接写入光标处，结束后由最终文本替换且不自动发送", async () => {
    await startRecording();
    await waitForEditorText(`${PREFIX}模拟临时`, "录音中识别结果没有写入光标处");
    // While recording, the volume dot matrix shows; the fake device outputs a continuous sine tone, so dots with volume should appear.
    const waveform = await byId(TID_V4_COMPOSER_VOICE_WAVEFORM);
    await waveform.waitForDisplayed({ timeout: 5_000, timeoutMsg: "录音中没有显示音量点阵" });
    await browser.waitUntil(
      async () => Number(await waveform.getAttribute("data-voice-active-dots")) > 0,
      { timeout: 5_000, timeoutMsg: "音量点阵没有随麦克风输入变化" },
    );
    const visual = await browser.execute(
      (buttonId, waveformId) => {
        const button = document.querySelector<HTMLElement>(`[data-testid="${buttonId}"]`)!;
        const wave = document.querySelector<HTMLElement>(`[data-testid="${waveformId}"]`)!;
        // The shared Button base class itself carries aria-invalid:border-destructive, so class names cannot be the judge; compare the actual rendered colors.
        const colorOf = (className: string) => {
          const probe = document.createElement("span");
          probe.className = className;
          document.body.append(probe);
          const color = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return color;
        };
        const iconBlue = colorOf("bg-voice-input-wave");
        const accent = colorOf("bg-voice-input-surface");
        return {
          expandTransition: getComputedStyle(wave.parentElement!.parentElement!).transitionProperty,
          destructiveColors: [colorOf("bg-destructive"), colorOf("bg-destructive-surface")],
          buttonBackground: getComputedStyle(button).backgroundColor,
          stopColor: getComputedStyle(button.querySelector("span")!).backgroundColor,
          iconBlue,
          accent,
          pillBackground: getComputedStyle(button.parentElement!).backgroundColor,
          barColor: getComputedStyle(wave.firstElementChild!).backgroundColor,
          waveWidth: wave.getBoundingClientRect().width,
          buttonWidth: button.getBoundingClientRect().width,
        };
      },
      TID_V4_COMPOSER_VOICE_INPUT,
      TID_V4_COMPOSER_VOICE_WAVEFORM,
    );
    // The stop button is ghost (after clicking, the mouse stays on the button, possibly a hover background), and does not use the destructive color;
    // the dot matrix is no wider than 3 times the button width.
    expect(visual.destructiveColors).not.toContain(visual.buttonBackground);
    // The capsule background, waveform and stop square use DESIGN.md's sky-family voice input tokens.
    expect(visual.stopColor).toBe(visual.iconBlue);
    expect(visual.barColor).toBe(visual.iconBlue);
    expect(visual.pillBackground).toBe(visual.accent);
    expect(visual.waveWidth).toBeLessThanOrEqual(visual.buttonWidth * 3);
    // The capsule expands with a width transition instead of appearing instantly.
    expect(visual.expandTransition).toContain("grid-template-columns");
    // Capture must exceed 300ms to avoid being judged as speech too short.
    await browser.pause(1_000);
    await (await byId(TID_V4_COMPOSER_VOICE_INPUT)).click();
    await waitForVoiceState("idle", "识别完成后没有回到空闲");

    // The final text replaces the interim result instead of appending; the input box still having content proves nothing was auto-sent.
    await waitForEditorText(`${PREFIX}你好世界`, "最终文本没有替换临时结果");
    expect(await byId(TID_V4_COMPOSER_VOICE_WAVEFORM).isExisting()).toBe(false);
    const state = await mockState();
    expect(state.ticketRequests).toHaveLength(1);
    expect(state.ticketRequests[0]!.authorization).toMatch(/^Bearer \S+/u);
    expect(JSON.parse(state.ticketRequests[0]!.body)).toEqual({ mode: "realtime" });
    const session = state.sessions[0]!;
    expect(session.start).toMatchObject({
      type: "start",
      audio: { encoding: "pcm_s16le", sample_rate: 16000, channels: 1 },
      language: "zh-CN",
    });
    // The fake device outputs audio continuously; at least 1 second of 16kHz PCM16.
    expect(session.audioBytes).toBeGreaterThan(16_000);
    expect(session.audioBytes % 2).toBe(0);
    expect(session.controls).toEqual(["finish"]);
    // Tail-chunk regression: the under-100ms audio flushed at stop must also be sent, all arriving at the server before finish.
    let capturedBytes: number | null = null;
    await browser.waitUntil(
      async () => {
        capturedBytes = await lastCapturedBytes();
        return capturedBytes !== null;
      },
      { timeout: 5_000, timeoutMsg: "运行时日志里没有采集统计" },
    );
    expect(session.audioBytesAtFinish).toBe(capturedBytes);
    expect(session.audioAfterFinish).toBe(0);
  });

  it("VI-02: 录音中按 Escape 取消并删除语音文字", async () => {
    await startRecording();
    await waitForEditorText(`${PREFIX}模拟临时`, "录音中识别结果没有写入");
    await browser.keys("Escape");
    await waitForVoiceState("idle", "Escape 后没有回到空闲");
    await browser.waitUntil(async () => (await mockState()).sessions[0]?.closed === true, {
      timeout: 5_000,
      timeoutMsg: "取消后服务端连接没有关闭",
    });
    expect((await mockState()).sessions[0]!.controls).toEqual(["cancel"]);
    expect(await editorText()).toBe(PREFIX);
  });

  it("VI-06: 录音中用户开始输入时与点击停止一致，最终文本替换语音文字且保留用户输入", async () => {
    await startRecording();
    await waitForEditorText(`${PREFIX}模拟临时`, "录音中识别结果没有写入");
    // Capture must exceed 300ms to avoid being judged as speech too short.
    await browser.pause(1_000);
    await browser.keys("abc");
    await waitForVoiceState("idle", "用户输入后语音输入没有结束");
    // Go through finish, not cancel: the server's final text replaces the interim result, and characters the user typed afterwards are kept.
    expect((await mockState()).sessions[0]!.controls).toEqual(["finish"]);
    await waitForEditorText(`${PREFIX}你好世界abc`, "最终文本没有替换临时结果或用户输入丢失");
  });

  it("VI-07: 录音中点击发送时先等最终文本，再发送最终文本", async () => {
    await startRecording();
    await waitForEditorText(`${PREFIX}模拟临时`, "录音中识别结果没有写入");
    await browser.pause(1_000);
    await (await byId(TID_V4_COMPOSER_SEND)).click();
    let sent: string[] = [];
    await browser.waitUntil(
      async () => {
        sent = await sentUserMessages();
        return sent.some((text) => text.includes(`${PREFIX}你好世界`));
      },
      {
        timeout: 15_000,
        timeoutMsg: `发送的消息不是语音识别的最终文本; sent=${JSON.stringify(sent)}`,
      },
    );
    expect((await mockState()).sessions[0]!.controls).toEqual(["finish"]);
    expect(sent.some((text) => text.includes("模拟临时"))).toBe(false);
  });

  it("VI-08: 等待识别结果期间切换会话，中止本次发送，不串会话", async () => {
    const sessionA = await createSession("VI08-A");
    const sessionB = await createSession("VI08-B");
    // B has its own draft: switching back to B restores it.
    await setV4ComposerText("B草稿");
    await selectV4TaskById(sessionA);
    const userMessagesA = await sentUserMessages();

    await resetMock({
      kind: "normal",
      partial: "模拟临时",
      final: "切换后不应出现",
      holdFinal: true,
    });
    await resetEditor();
    await startRecording();
    await waitForEditorText(`${PREFIX}模拟临时`, "录音中识别结果没有写入");
    await browser.pause(1_000);
    await (await byId(TID_V4_COMPOSER_SEND)).click();
    // The server has received finish but the final result is withheld: the send is waiting for recognition.
    await browser.waitUntil(
      async () => (await mockState()).sessions[0]?.controls.includes("finish") === true,
      { timeout: 5_000, timeoutMsg: "点击发送后没有发出 finish" },
    );

    await selectV4TaskById(sessionB);
    await releaseHeldCompletions();
    await browser.pause(1_500);
    // After the stale submission resumes, it notices the target changed and aborts (not relying on a later guard happening to catch it).
    expect(await runtimeLogText()).toContain("[voice-input] submit aborted");
    // B: the draft is still there, received none of A's content, and was not cleared by a send.
    expect(await editorText()).toBe("B草稿");
    expect(await sentUserMessages()).toEqual(
      expect.not.arrayContaining([expect.stringContaining("B草稿")]),
    );

    await selectV4TaskById(sessionA);
    // A: no submission happened after switching away; the interim voice text stays in A's draft. Wait for the timeline to finish loading first.
    await browser.waitUntil(async () => (await sentUserMessages()).length > 0, {
      timeout: 15_000,
      timeoutMsg: "切回 A 后时间线没有加载",
    });
    expect(await sentUserMessages()).toEqual(userMessagesA);
    await waitForEditorText(`${PREFIX}模拟临时`, "A 的草稿没有保留临时语音文字");
  });

  it("VI-09: 首个识别结果前用户已开始输入，最终文本插在录音开始处且不移动光标", async () => {
    await resetMock({ kind: "normal", partial: "", final: "你好世界" });
    await startRecording();
    await browser.pause(1_000);
    await browser.keys("abc");
    await waitForVoiceState("idle", "用户输入后语音输入没有结束");
    await waitForEditorText(`${PREFIX}你好世界abc`, "最终文本没有插在录音开始处");
    // The cursor is still after the user-typed abc: further typed characters follow abc.
    await browser.keys("d");
    await waitForEditorText(`${PREFIX}你好世界abcd`, "最终文本写入后光标被移动");
  });

  it("VI-10: 首个识别结果前用户在录音开始点之前输入，开始点失效，最终文本追加到末尾", async () => {
    await resetMock({ kind: "normal", partial: "", final: "你好世界" });
    await startRecording();
    await browser.pause(1_000);
    // Move the cursor to the line start and type: the content before the recording start point (after the "prefix") changed, so the old offset cannot be reused.
    // Move the cursor to the line start with a DOM selection: on macOS a WebDriver-issued Cmd+← does not move the contenteditable cursor.
    await browser.execute((id) => {
      const root = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const first = walker.nextNode();
      if (first) window.getSelection()?.collapse(first, 0);
    }, TID_V4_COMPOSER_INPUT);
    await browser.pause(100);
    await browser.keys("ab");
    await waitForVoiceState("idle", "用户输入后语音输入没有结束");
    // Do not split the "prefix"; append to the end per spec; the cursor is still after the user-typed ab.
    await waitForEditorText(`ab${PREFIX}你好世界`, "开始点失效时最终文本没有追加到末尾");
    await browser.keys("c");
    await waitForEditorText(`abc${PREFIX}你好世界`, "最终文本写入后光标被移动");
  });

  it("VI-11: 等待识别期间新增附件，随消息发出并在发送后从输入框清除", async () => {
    // Start from a new draft: the previous case's session may still have a turn in flight, and a voice message would queue instead of appearing on the timeline.
    await startNewV4Draft();
    await resetMock({ kind: "normal", partial: "模拟临时", final: "你好世界", holdFinal: true });
    await resetEditor();
    await startRecording();
    await waitForEditorText(`${PREFIX}模拟临时`, "录音中识别结果没有写入");
    await browser.pause(1_000);
    await (await byId(TID_V4_COMPOSER_SEND)).click();
    await browser.waitUntil(
      async () => (await mockState()).sessions[0]?.controls.includes("finish") === true,
      { timeout: 5_000, timeoutMsg: "点击发送后没有发出 finish" },
    );
    // The send is waiting for recognition: add an attachment now and wait for it to finish uploading.
    await pasteV4ComposerFileAttachment("vi11-added.png");
    await $("[data-composer-attachment-remove]").waitForExist({
      timeout: 15_000,
      timeoutMsg: "附件没有出现在输入框",
    });
    await browser.waitUntil(
      async () =>
        browser.execute(
          () =>
            document.querySelector(
              '[data-composer-file-attachments-row="true"] [aria-busy="true"]',
            ) === null,
        ),
      { timeout: 15_000, timeoutMsg: "附件没有上传就绪" },
    );
    await releaseHeldCompletions();

    let sent: { id: string | null; text: string } | undefined;
    await browser.waitUntil(
      async () => {
        sent = (await getV4Messages("user")).find((message) =>
          message.text.includes(`${PREFIX}你好世界`),
        );
        return sent !== undefined;
      },
      { timeout: 15_000, timeoutMsg: "没有发出语音最终文本" },
    );
    // The attachment belongs to this send: the message carries it, and nothing lingers in the input box after sending.
    expect(await waitForV4RowAttachments(15_000, ["vi11-added.png"])).toContain("vi11-added.png");
    await browser.waitUntil(
      async () => !(await $("[data-composer-attachment-remove]").isExisting()),
      { timeout: 5_000, timeoutMsg: "发送后附件仍残留在输入框里" },
    );
  });

  it("VI-12: 用户在语音文字后追加输入再按 Escape，只删除语音文字，保留用户输入", async () => {
    await resetMock({ kind: "normal", partial: "模拟临时", final: "迟到结果", holdFinal: true });
    await startRecording();
    await waitForEditorText(`${PREFIX}模拟临时`, "录音中识别结果没有写入");
    await browser.pause(1_000);
    // The cursor is at the end of the voice text: appended characters enter the same text node, and the recording enters recognizing.
    await browser.keys("abc");
    await waitForEditorText(`${PREFIX}模拟临时abc`, "用户输入没有写入");
    await waitForVoiceState("finishing", "用户输入后没有进入识别中");
    await browser.keys("Escape");
    await waitForVoiceState("idle", "Escape 后没有回到空闲");
    await waitForEditorText(`${PREFIX}abc`, "Escape 后语音文字没有删除，或用户输入丢失");
    await browser.waitUntil(
      async () => (await mockState()).sessions[0]?.controls.includes("cancel") === true,
      { timeout: 5_000, timeoutMsg: "Escape 后服务端没有收到 cancel" },
    );
    // A late final result must not be written back into the input box.
    await releaseHeldCompletions();
    await browser.pause(1_000);
    expect(await editorText()).toBe(`${PREFIX}abc`);
    // The cursor is still after abc.
    await browser.keys("d");
    await waitForEditorText(`${PREFIX}abcd`, "删除语音文字后光标位置不对");
  });

  it("VI-03: 服务端繁忙时提示稍后再试", async () => {
    await resetMock({ kind: "ticket-error", status: 429, errorCode: "rate_limited" });
    await (await byId(TID_V4_COMPOSER_VOICE_INPUT)).click();
    await waitForToastContaining("语音识别繁忙，请稍后再试", "限流后没有提示");
    await waitForVoiceState("idle", "限流后没有回到空闲");
    expect((await mockState()).sessions).toHaveLength(0);
  });

  it("VI-04: 服务端返回空文本时提示没有识别到内容", async () => {
    await resetMock({ kind: "empty-final" });
    await startRecording();
    await browser.pause(1_000);
    const before = await editorText();
    await (await byId(TID_V4_COMPOSER_VOICE_INPUT)).click();
    await waitForToastContaining("没有识别到内容", "空结果后没有提示");
    expect(await editorText()).toBe(before);
  });

  it("VI-05: 系统拒绝麦克风权限时显示引导浮层，按钮打开系统麦克风设置", async function () {
    if (process.platform === "linux") this.skip();
    await browser.electron.restoreAllMocks();
    await mockMicrophonePermission("denied");
    const openExternal = await browser.electron.mock("shell", "openExternal");
    await openExternal.mockResolvedValue(undefined);

    await openPermissionGuide();
    // With system permission denied, no ticket is requested and no toast is shown.
    expect((await mockState()).ticketRequests).toHaveLength(0);
    expect((await getToastMessages()).some((message) => message.includes("没有麦克风权限"))).toBe(
      false,
    );
    // Opening the overlay does not move focus: focus stays in the input box (beforeEach already focused it).
    expect(
      await browser.execute(
        (id) =>
          document.querySelector(`[data-testid="${id}"]`)?.contains(document.activeElement) ??
          false,
        TID_V4_COMPOSER_INPUT,
      ),
    ).toBe(true);
    // 「重新授权」 ("Re-authorize") is only offered on macOS.
    expect(await byId(TID_V4_COMPOSER_VOICE_PERMISSION_REAUTHORIZE).isExisting()).toBe(
      process.platform === "darwin",
    );
    await (await byId(TID_V4_COMPOSER_VOICE_PERMISSION_OPEN_SETTINGS)).click();
    const expectedUrl =
      process.platform === "darwin"
        ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        : "ms-settings:privacy-microphone";
    await browser.waitUntil(
      async () => {
        try {
          await expect(openExternal).toHaveBeenCalledWith(expectedUrl);
          return true;
        } catch {
          return false;
        }
      },
      { timeout: 5_000, timeoutMsg: `没有打开 ${expectedUrl}` },
    );
    // The overlay stays after settings opens, and the user can keep operating after returning.
    expect(await byId(TID_V4_COMPOSER_VOICE_PERMISSION_GUIDE).isDisplayed()).toBe(true);
  });

  // A packaged build would really run tccutil to reset this machine's Spark microphone record; run only on the dev Electron (the dev build skips tccutil).
  describe("macOS 重新授权", () => {
    before(function () {
      if (process.platform !== "darwin" || process.env.SPARK_E2E_PACKAGED_APP_PATH?.trim()) {
        this.skip();
      }
    });

    it("VI-15: 重置后状态变为未询问，系统弹框允许后关闭浮层并提示已开启", async () => {
      await browser.electron.restoreAllMocks();
      const status = await browser.electron.mock("systemPreferences", "getMediaAccessStatus");
      await status.mockReturnValue("denied");
      await openPermissionGuide();

      // Simulate a successful tccutil reset: afterwards the read is not-asked, and the user clicks 「允许」 ("Allow") in the system dialog.
      await status.mockReturnValue("not-determined");
      const ask = await browser.electron.mock("systemPreferences", "askForMediaAccess");
      await ask.mockResolvedValue(true);
      await (await byId(TID_V4_COMPOSER_VOICE_PERMISSION_REAUTHORIZE)).click();

      await byId(TID_V4_COMPOSER_VOICE_PERMISSION_GUIDE).waitForExist({
        reverse: true,
        timeout: 5_000,
        timeoutMsg: "重新授权成功后浮层没有关闭",
      });
      await waitForToastContaining("已开启麦克风权限", "重新授权成功后没有提示");
      await expect(ask).toHaveBeenCalledWith("microphone");
      // Recording does not start automatically.
      expect(await voiceState()).toBe("idle");
      expect((await mockState()).ticketRequests).toHaveLength(0);
    });

    it("VI-16: 重置后当前进程仍读到 denied，浮层改为需要重启", async () => {
      await browser.electron.restoreAllMocks();
      await mockMicrophonePermission("denied");
      const ask = await browser.electron.mock("systemPreferences", "askForMediaAccess");
      await ask.mockResolvedValue(false);
      await openPermissionGuide();

      await (await byId(TID_V4_COMPOSER_VOICE_PERMISSION_REAUTHORIZE)).click();
      await browser.waitUntil(
        async () =>
          (await byId(TID_V4_COMPOSER_VOICE_PERMISSION_GUIDE).getAttribute(
            "data-voice-permission-phase",
          )) === "restart-required",
        { timeout: 5_000, timeoutMsg: "重置后仍是 denied 时没有提示需要重启" },
      );
      expect(await byId(TID_V4_COMPOSER_VOICE_PERMISSION_RELAUNCH).isDisplayed()).toBe(true);
      // The system prompt is not invoked while the state has not become not-asked.
      await expect(ask).not.toHaveBeenCalled();
    });
  });

  it("VI-17: 浮层打开时窗口重新获得焦点，权限已开启则关闭浮层", async function () {
    if (process.platform === "linux") this.skip();
    await browser.electron.restoreAllMocks();
    const status = await browser.electron.mock("systemPreferences", "getMediaAccessStatus");
    await status.mockReturnValue("denied");
    await openPermissionGuide();

    // The user returns to Spark after turning the switch on in system settings.
    await status.mockReturnValue("granted");
    // The overlay's focus listener attaches in a React effect, one frame later than the overlay appears; resend focus until the overlay closes.
    await browser.waitUntil(
      async () => {
        await browser.execute(() => window.dispatchEvent(new Event("focus")));
        return !(await byId(TID_V4_COMPOSER_VOICE_PERMISSION_GUIDE).isExisting());
      },
      { timeout: 5_000, interval: 300, timeoutMsg: "权限开启后回到窗口，浮层没有关闭" },
    );
    await waitForToastContaining("已开启麦克风权限", "权限开启后没有提示");
    expect(await voiceState()).toBe("idle");
  });

  it("VI-18: 焦点在输入框外时按快捷键，焦点移入输入框并开始录音，再按一次结束", async () => {
    // Focus leaves the input box: the event target is body, outside any conversation area, handled by the Composer of the main area's focused pane.
    await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
    expect(await isFocusInComposerInput()).toBe(false);

    await pressVoiceShortcut();
    await waitForVoiceState("recording", "按快捷键后没有进入录音状态");
    expect(await isFocusInComposerInput()).toBe(true);
    // The cursor restores to the editor's last selection (the end), and the recognition result is written after the existing text.
    await waitForEditorText(`${PREFIX}模拟临时`, "快捷键开始录音后识别结果没有写入");

    // Capture must exceed 300ms to avoid being judged as speech too short.
    await browser.pause(1_000);
    await pressVoiceShortcut();
    await waitForVoiceState("idle", "再按快捷键后识别没有结束");
    await waitForEditorText(`${PREFIX}你好世界`, "快捷键结束录音后最终文本没有替换临时结果");
    expect((await mockState()).sessions[0]!.controls).toEqual(["finish"]);
  });

  it("VI-19: 快捷键已被用户显式绑给其他命令时，语音输入让位且设置页显示未分配", async () => {
    // The settings file is only read at startup or refresh. Earlier cases created sessions, so a refresh may restore a session from another workspace,
    // so do not wait for the default workspace, only for Composer's microphone button to appear.
    await seedSettings({ shortcutBindings: { findInTask: ["CmdOrCtrl+Shift+d"] } });
    await browser.refresh();
    try {
      await waitForVoiceButtonAfterRefresh();
      await resetEditor();
      await pressVoiceShortcut();
      // The key press only triggers the user-bound in-task find.
      await browser.waitUntil(
        async () =>
          browser.execute(() =>
            [...document.querySelectorAll('[role="dialog"] h2')].some(
              (title) => title.textContent === "在任务中查找",
            ),
          ),
        { timeout: 5_000, timeoutMsg: "按键没有打开任务内查找" },
      );
      // Wait long enough: if voice input also answered the key press, a ticket would already have been requested by then.
      await browser.pause(1_000);
      expect(await voiceState()).toBe("idle");
      expect((await mockState()).ticketRequests).toHaveLength(0);
      await browser.keys("Escape");

      await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, {
        timeout: 15_000,
        timeoutMsg: "没有找到设置入口按钮",
      });
      await byId(TID_SETTINGS_PAGE).waitForDisplayed({ timeout: 15_000 });
      await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "shortcuts"), {
        timeout: 15_000,
        timeoutMsg: "设置页没有出现快捷键分区入口",
      });
      const unassigned = await byId("settings-shortcut-bind-toggleVoiceInput-unassigned");
      await unassigned.waitForDisplayed({
        timeout: 10_000,
        timeoutMsg: "设置页语音输入快捷键没有显示未分配",
      });
      expect((await unassigned.getText()).trim()).toBe("未分配");
      await clickTestIdByDom(TID_SETTINGS_BACK_BUTTON, {
        timeout: 15_000,
        timeoutMsg: "设置页没有出现返回按钮",
      });
    } finally {
      await seedSettings({ shortcutBindings: originalSettings.shortcutBindings ?? {} });
      await browser.refresh();
      await waitForVoiceButtonAfterRefresh();
    }
  });

  it("VI-20: 改绑为纯 Shift 字符时，在可编辑元素内正常输入，在非编辑区域才开始录音", async () => {
    await seedSettings({ shortcutBindings: { toggleVoiceInput: ["Shift+d"] } });
    await browser.refresh();
    try {
      await waitForVoiceButtonAfterRefresh();
      await resetEditor();
      // After a refresh the test bridge's focus() may not get DOM focus (measured: focus stays on body),
      // and key presses would land in non-editing areas. Put focus into the input box with a real click and confirm before pressing keys.
      await (await byId(TID_V4_COMPOSER_INPUT)).click();
      await browser.waitUntil(isFocusInComposerInput, {
        timeout: 5_000,
        timeoutMsg: "点击后焦点没有进入 Composer 输入框",
      });
      // Typing uppercase D inside Composer: the character is written, voice does not start.
      await browser.keys(["Shift", "d"]);
      await browser.waitUntil(async () => (await editorText()).includes("D"), {
        timeout: 5_000,
        timeoutMsg: `Composer 内的大写 D 被快捷键吞掉; latest=${JSON.stringify(await editorText())}`,
      });
      expect(await voiceState()).toBe("idle");
      // Typing uppercase D inside the find box: likewise typed normally.
      await pressPrimaryKey("f");
      await waitForFindInputFocused();
      await browser.keys(["Shift", "d"]);
      await browser.waitUntil(async () => (await findInputValue()) === "D", {
        timeout: 5_000,
        timeoutMsg: `查找框内的大写 D 被快捷键吞掉; latest=${await findInputValue()}`,
      });
      // Wait long enough: if voice input answered the key press, a ticket would already have been requested by then.
      await browser.pause(1_000);
      expect(await voiceState()).toBe("idle");
      expect((await mockState()).ticketRequests).toHaveLength(0);
      await browser.keys("Escape");

      // Key press in a non-editing area: recording starts as usual.
      await browser.execute(() => (document.activeElement as HTMLElement | null)?.blur());
      await browser.keys(["Shift", "d"]);
      await waitForVoiceState("recording", "非编辑区域按 Shift+D 没有开始录音");
      await browser.keys("Escape");
      await waitForVoiceState("idle", "Escape 后没有回到空闲");
    } finally {
      await seedSettings({ shortcutBindings: originalSettings.shortcutBindings ?? {} });
      await browser.refresh();
      await waitForVoiceButtonAfterRefresh();
    }
  });

  it("VI-21: 识别中按快捷键与按钮一致不响应，不拦截按键也不移动焦点", async () => {
    await resetMock({ kind: "normal", partial: "模拟临时", final: "你好世界", holdFinal: true });
    await startRecording();
    await waitForEditorText(`${PREFIX}模拟临时`, "录音中识别结果没有写入");
    // Capture must exceed 300ms to avoid being judged as speech too short.
    await browser.pause(1_000);
    await pressVoiceShortcut();
    // The server withholds the final result; the state stays in recognizing.
    await waitForVoiceState("finishing", "按快捷键结束录音后没有进入识别中");

    // Move focus to the find box, then press the shortcut once more.
    await pressPrimaryKey("f");
    await waitForFindInputFocused();
    await pressVoiceShortcut();
    await browser.pause(500);
    expect(await isFindInputFocused()).toBe(true);
    expect(await voiceState()).toBe("finishing");
    expect((await mockState()).sessions[0]!.controls).toEqual(["finish"]);

    await releaseHeldCompletions();
    await waitForVoiceState("idle", "放行最终结果后没有回到空闲");
    await waitForEditorText(`${PREFIX}你好世界`, "最终文本没有替换临时结果");
  });

  it("VI-22: 审批卡片出现时取消录音并保留文字，卡片显示期间快捷键不开始录音", async () => {
    // The fixture (fixtures/upstream/ui-shell/composer-voice-input.json) delays 4 seconds before returning a Bash call that needs approval,
    // and in guarded mode the recursive delete must pop the approval card; recording starts within those 4 seconds.
    await startNewV4Draft();
    await switchV4Mode("guarded");
    await sendV4Prompt("E2E_VOICE_BLOCKED Execute the fixture command once.");
    // The draft promotion changes the sessionId, and switching sessions itself cancels recording; wait for the promotion to finish and the button to be usable first,
    // ensuring the cancellation observed below comes from the approval card.
    await waitForV4Pane(
      (snapshot) => Boolean(snapshot.sessionId) && snapshot.sessionId !== "draft",
      "VI-22 发送后没有生成会话",
      30_000,
    );
    await browser.waitUntil(
      async () =>
        (await (await byId(TID_V4_COMPOSER_VOICE_INPUT)).getAttribute("disabled")) === null,
      { timeout: 10_000, timeoutMsg: "会话连接后麦克风按钮没有变为可用" },
    );
    await startRecording();
    await waitForEditorText("模拟临时", "录音中识别结果没有写入");

    // The approval card replaces and hides Composer: recording cancels, the server receives cancel, the button is disabled.
    await waitForV4PermissionDialogInComposerDock();
    try {
      await waitForVoiceState("idle", "审批卡片出现后录音没有取消");
      await browser.waitUntil(async () => (await mockState()).sessions[0]?.closed === true, {
        timeout: 5_000,
        timeoutMsg: "取消后服务端连接没有关闭",
      });
      expect((await mockState()).sessions[0]!.controls).toEqual(["cancel"]);
      expect(
        await (await byId(TID_V4_COMPOSER_VOICE_INPUT)).getAttribute("disabled"),
      ).not.toBeNull();

      // Pressing the shortcut while the card shows: recording does not start, and no new ticket is requested.
      await pressVoiceShortcut();
      await browser.pause(1_000);
      expect(await voiceState()).toBe("idle");
      expect((await mockState()).ticketRequests).toHaveLength(1);
    } finally {
      // The approval must be settled even when an assertion fails, otherwise the card keeps hiding Composer and later cases cannot find the microphone button.
      if (await hasV4PermissionDialog()) {
        await denyV4PermissionWithFeedback("VI-22: do not execute.");
      }
    }

    // After denial the turn ends, Composer shows again, and the interim text stays in the draft.
    await waitForV4TimelineContaining("E2E_VOICE_BLOCKED_DONE");
    await byId(TID_V4_COMPOSER_INPUT).waitForDisplayed({
      timeout: 10_000,
      timeoutMsg: "拒绝审批后 Composer 没有恢复显示",
    });
    expect(await editorText()).toBe("模拟临时");
  });

  // Host's network transport only reads proxy settings at startup, so this group of cases restarts the app; it is placed last, and the original proxy settings are restored at the end.
  describe("经 HTTP 代理", () => {
    let proxy: Awaited<ReturnType<typeof startAsrFrameDroppingProxy>>;
    let originalNetwork: { httpProxy?: string; httpProxyNoProxy?: string };

    const restartWithNetwork = async (network: {
      httpProxy?: string;
      httpProxyNoProxy?: string;
    }) => {
      await reloadElectronSessionSafely(browser, {
        afterElectronProcessExit: async () => {
          await seedSettings(network);
        },
      });
      // After restart the last session is restored and the active workspace may not be the default one; this group only needs Composer and the voice button.
      await byId(TID_V4_COMPOSER_VOICE_INPUT).waitForDisplayed({
        timeout: 30_000,
        timeoutMsg: "重启后没有显示语音输入按钮",
      });
    };

    /** Host failure logs added after this click (in order of appearance) */
    const failureLogsSince = async (before: number) =>
      [...(await runtimeLogText()).matchAll(/voice input failed (\{.*\})/gu)]
        .slice(before)
        .map((match) => JSON.parse(match[1]!) as Record<string, unknown>);

    before(async () => {
      proxy = await startAsrFrameDroppingProxy();
      // Capture mode presets a proxy (No Proxy includes 127.0.0.1); restore the original values at the end.
      const { httpProxy, httpProxyNoProxy } = await readSettings();
      originalNetwork = { httpProxy, httpProxyNoProxy };
      // httpProxyNoProxy cannot be written as an empty string (the schema requires non-empty, otherwise the whole settings file falls back to defaults); use undefined to delete it.
      await restartWithNetwork({ httpProxy: proxy.url, httpProxyNoProxy: undefined });
    });

    after(async () => {
      await restartWithNetwork(originalNetwork);
      await proxy.close();
    });

    it("VI-13: 代理在握手后丢弃 WS 数据帧，提示代理问题并记录握手结果", async () => {
      const before = (await failureLogsSince(0)).length;
      await (await byId(TID_V4_COMPOSER_VOICE_INPUT)).click();
      await waitForToastContaining(
        "无法通过 HTTP 代理连接语音识别服务",
        "代理断开后没有提示代理问题",
      );
      await waitForVoiceState("idle", "代理断开后没有回到空闲");
      // The ticket succeeds through the proxy; the WS handshake completes through the proxy, start is dropped by the proxy, and the server never receives it.
      expect(proxy.upgradedSockets).toBe(1);
      const state = await mockState();
      expect(state.ticketRequests).toHaveLength(1);
      expect(state.sessions).toHaveLength(1);
      expect(state.sessions[0]?.start).toBeUndefined();
      expect(await runtimeLogText()).toMatch(/voice input socket open .*"viaProxy":true/u);
      // The same line may appear in several log files; take the newest one after this click.
      expect((await failureLogsSince(before)).at(-1)).toMatchObject({
        code: "proxy",
        stage: "socket",
        opened: true,
        viaProxy: true,
        closeCode: 1006,
        wasClean: false,
      });
    });

    it("VI-14: 服务端在握手阶段拒绝时提示通用失败，不归为代理问题", async () => {
      await resetMock({ kind: "ws-reject", status: 403 });
      const upgradedBefore = proxy.upgradedSockets;
      const before = (await failureLogsSince(0)).length;
      await (await byId(TID_V4_COMPOSER_VOICE_INPUT)).click();
      await waitForToastContaining("语音识别失败，请重试", "握手被拒后没有提示通用失败");
      await waitForVoiceState("idle", "握手被拒后没有回到空闲");
      // The handshake never succeeded: the proxy only forwarded a 403, never entered frame-dropping, and the server established no session.
      expect(proxy.upgradedSockets).toBe(upgradedBefore);
      expect((await mockState()).sessions).toHaveLength(0);
      // The previous case's proxy toast may still be up; classification is based on Host logs.
      await browser.waitUntil(async () => (await failureLogsSince(before)).length > 0, {
        timeout: 5_000,
        timeoutMsg: "握手被拒后 Host 没有记录失败",
      });
      expect((await failureLogsSince(before)).at(-1)).toMatchObject({
        code: "failed",
        stage: "handshake",
        opened: false,
        viaProxy: true,
      });
    });
  });
});
