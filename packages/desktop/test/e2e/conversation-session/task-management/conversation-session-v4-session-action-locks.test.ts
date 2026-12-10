// O22 / PV4-14 (fork part): the fork and file-undo session locks are issued only by availability
// (docs/v4-refactor/02-projection.md, "session locks and row-level eligibility").
// Evidence layer L3: real Write checkpoint + controlled stream running + controlled manual compact, with desktop and
// phone `/remote` reading the same session. Row-level actions not flipping with locks, command rejection, Hook review and cancel timing are proven by
// apps/spark-cli/packages/bootstrap/tests/product-projection-session-locks.test.ts.
import { appendFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import {
  testId,
  TID_TASK_ITEM,
  TID_V4_COMPOSER_INPUT,
  TID_V4_COMPOSER_SEND,
  TID_V4_FILE_REWIND_CONFIRM_LOCKED,
  TID_V4_FILE_SUMMARY_UNDO_LOCKED,
} from "@spark/shared/test-ids";
import { releaseControlledReplay } from "#e2e/helpers/controlled-replay";
import { waitForCompactMarkerStatus } from "#e2e/helpers/conversation-session-compact";
import { clearAppData } from "#e2e/helpers/desktop-app";
import { resolveE2ERuntimePath } from "#e2e/helpers/e2e-runtime-paths";
import { openMobilePairingPage, seedMobileFixtureLogin } from "#e2e/helpers/mobile-pairing";
import { obtainUnreadPairingUrl } from "#e2e/helpers/web-remote-unread";
import {
  clickV4Stop,
  getV4ConversationState,
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  sendV4Prompt,
  switchV4Mode,
  waitForV4ConversationState,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const CASE_NAME = "conversation-session-v4-session-action-locks";
const RUNTIME_ROOT = resolveE2ERuntimePath(CASE_NAME);
const FILE_PATH = resolveE2ERuntimePath(CASE_NAME, "locks.txt");
const FILE_CONTENT = "session-locks-line-1\nsession-locks-line-2\n";
const WRITE_MARKER = "E2E_SESSION_LOCKS_WRITE";
const RUNNING_MARKER = "E2E_SESSION_LOCKS_RUNNING";
const RUNNING_FIXTURE_ID = "session-locks-running-controlled";
const MOBILE_MARKER = "E2E_SESSION_LOCKS_MOBILE";
const MOBILE_FIXTURE_ID = "session-locks-mobile-controlled";
// The fixed hint shown when a lock disables the action (docs/ui/task-file-change-summary.md), in both Chinese and English UI languages.
const LOCKED_HINTS = [
  "会话正在运行或有待处理的请求，完成后可撤销",
  "The session is running or has a pending request. You can undo after it finishes.",
];
const COMPACT_FIXTURE_ID = "session-locks-compact-controlled";
const SURFACE_TIMEOUT_MS = 30_000;
const SURFACE_POLL_MS = 200;

type UndoState = "missing" | "enabled" | "disabled";

interface LockSurface {
  forkButtons: number;
  undo: UndoState;
}

interface ExpectedSurface {
  fork: "present" | "absent";
  undo: Exclude<UndoState, "missing">;
}

describe("O22 fork 与文件撤销的 session 锁", () => {
  let mobileBrowser: Browser | undefined;
  let mobile: Page | undefined;

  afterEach(async () => {
    // On failure the controlled stream is still hanging and round 2 or compact is still running; stop aborts the upstream request and releases the controlled stream,
    // avoiding leaving a running state for the cleanup in after.
    await stopActiveWorkIfNeeded();
    await rm(RUNTIME_ROOT, { force: true, recursive: true });
  });

  after(async () => {
    if (mobile && process.env.SPARK_E2E_ARTIFACT_DIR)
      await mobile
        .screenshot({ path: join(process.env.SPARK_E2E_ARTIFACT_DIR, "SAL-mobile.png") })
        .catch(() => undefined);
    await mobileBrowser?.close();
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("running 与 compact 期间撤销与 fork 入口只跟随 session 锁，桌面与手机一致", async function () {
    this.timeout(300_000);
    await rm(RUNTIME_ROOT, { force: true, recursive: true });
    await prepareV4ConversationE2E();
    await switchV4Mode("yolo");

    await sendV4Prompt(`${WRITE_MARKER}: create the fixture file.`);
    await waitForV4TimelineContaining(`${WRITE_MARKER}_DONE`, 90_000);
    await waitForFileContent(FILE_CONTENT);
    await waitForIdle("第 1 轮 Write 没有完成");
    const taskId = (await getV4ConversationState()).taskId;
    if (!taskId) throw new Error("第 1 轮完成后没有 taskId");
    await expectBothSurfaces({ fork: "present", undo: "enabled" }, "第 1 轮完成后");

    ({ browser: mobileBrowser, page: mobile } = await openMobileSession(taskId));
    await expectBothSurfaces({ fork: "present", undo: "enabled" }, "手机打开同一 session 后");

    // running: file undo is locked, historical-turn fork is unaffected (PV4-08 allows forking an earlier stable turn while running).
    await sendV4Prompt(`${RUNNING_MARKER}: keep streaming until released.`);
    await waitForV4TimelineContaining(`${RUNNING_MARKER}_PARTIAL`, 30_000);
    await expectBothSurfaces({ fork: "present", undo: "disabled" }, "第 2 轮 running 中");
    await expectLockedHintOnHover(SUMMARY_UNDO_SELECTOR, "running 中摘要卡的撤销按钮");
    await releaseControlledReplay(RUNNING_FIXTURE_ID);
    await waitForV4TimelineContaining(`${RUNNING_MARKER}_DONE`, 30_000);
    await waitForIdle("第 2 轮释放后没有完成");
    await expectBothSurfaces({ fork: "present", undo: "enabled" }, "第 2 轮完成后");

    // compact: fork and file undo are both locked, and both recover after it ends.
    await sendV4Prompt("/compact");
    const started = await waitForCompactMarkerStatus("started", "manual");
    await expectBothSurfaces({ fork: "absent", undo: "disabled" }, "手动 compact running 中");
    await releaseControlledReplay(COMPACT_FIXTURE_ID);
    await waitForCompactMarkerStatus("completed", "manual", started.inputId);
    await waitForIdle("手动 compact 释放后没有完成");
    await expectBothSurfaces({ fork: "present", undo: "enabled" }, "手动 compact 完成后");

    // After unlock the command side also releases: preview lists safe files and the "Undo files" button is enabled.
    await openDesktopUndoPreview();
    await waitForDesktopSafePreview();
    await waitForConfirmEnabled(true, "解锁后弹窗的撤销文件按钮");

    // The lock is added only after the dialog opens: the desktop is blocked by the modal, so the phone starts a round. The button must disable synchronously and show the reason,
    // never staying clickable while sending no command; it becomes usable again after this round ends.
    await sendMobilePrompt(`${MOBILE_MARKER}: keep streaming until released.`);
    await waitForConfirmEnabled(false, "手机发起一轮后弹窗的撤销文件按钮");
    await expectLockedHintOnHover(DIALOG_CONFIRM_SELECTOR, "锁定后弹窗的撤销文件按钮");
    await releaseControlledReplay(MOBILE_FIXTURE_ID);
    await waitForIdle("手机发起的一轮释放后没有完成");
    await waitForConfirmEnabled(true, "手机一轮结束后弹窗的撤销文件按钮");
    await closeDesktopUndoPreview();
    expect(await readFile(FILE_PATH, "utf8")).toBe(FILE_CONTENT);
  });

  async function sendMobilePrompt(prompt: string) {
    if (!mobile) throw new Error("手机页面没有打开");
    const composer = mobile.locator(`[data-testid="${TID_V4_COMPOSER_INPUT}"]`).first();
    await composer.click();
    await mobile.keyboard.type(prompt);
    await mobile.locator(`[data-testid="${TID_V4_COMPOSER_SEND}"]`).first().click();
    await mobile.getByText(`${MOBILE_MARKER}_PARTIAL`).first().waitFor({ timeout: 30_000 });
  }

  async function expectBothSurfaces(expected: ExpectedSurface, label: string) {
    const desktop = await waitForSurface(
      () => browser.execute(readLockSurfaceInPage),
      expected,
      `桌面：${label}`,
    );
    const page = mobile;
    const phone = page
      ? await waitForSurface(() => page.evaluate(readLockSurfaceInPage), expected, `手机：${label}`)
      : null;
    await recordSurfaces({ label, expected, desktop, phone });
  }
});

/** Runs in the browser: reads DOM only, no closure dependency, shared by desktop WebDriver and phone Playwright. */
function readLockSurfaceInPage(): LockSurface {
  const headerLabels = [
    "Expand changed files",
    "展开已更改文件",
    "Collapse changed files",
    "收起已更改文件",
  ];
  const undoLabels = ["Undo", "撤销"];
  const header = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find((button) =>
    headerLabels.includes(button.getAttribute("aria-label") ?? ""),
  );
  const undo = Array.from(
    header?.parentElement?.querySelectorAll<HTMLButtonElement>("button[title]") ?? [],
  ).find((button) => undoLabels.includes(button.getAttribute("title") ?? ""));
  return {
    forkButtons: document.querySelectorAll('[data-testid^="v4-fork-"]').length,
    undo: !undo ? "missing" : undo.disabled ? "disabled" : "enabled",
  };
}

function surfaceMatches(surface: LockSurface, expected: ExpectedSurface): boolean {
  const forkMatches =
    expected.fork === "present" ? surface.forkButtons > 0 : surface.forkButtons === 0;
  return forkMatches && surface.undo === expected.undo;
}

async function waitForSurface(
  read: () => Promise<LockSurface>,
  expected: ExpectedSurface,
  label: string,
): Promise<LockSurface> {
  let latest: LockSurface | null = null;
  const deadline = Date.now() + SURFACE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    latest = await read();
    if (surfaceMatches(latest, expected)) return latest;
    await new Promise((resolve) => setTimeout(resolve, SURFACE_POLL_MS));
  }
  throw new Error(`${label}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(latest)}`);
}

async function recordSurfaces(entry: {
  label: string;
  expected: ExpectedSurface;
  desktop: LockSurface;
  phone: LockSurface | null;
}) {
  const artifactDir = process.env.SPARK_E2E_ARTIFACT_DIR;
  if (!artifactDir) return;
  await appendFile(join(artifactDir, "SAL-surfaces.jsonl"), `${JSON.stringify(entry)}\n`);
}

// The disabled button carries pointer-events-none, so hover lands on the outer disabled-hint span.
const SUMMARY_UNDO_SELECTOR = `[data-testid="${TID_V4_FILE_SUMMARY_UNDO_LOCKED}"]`;
const DIALOG_CONFIRM_SELECTOR = `[data-testid="${TID_V4_FILE_REWIND_CONFIRM_LOCKED}"]`;
const CONFIRM_LABELS = ["撤销文件", "Undo files"];

async function expectLockedHintOnHover(selector: string, label: string) {
  const trigger = await $(selector);
  await trigger.waitForExist({
    timeout: SURFACE_TIMEOUT_MS,
    timeoutMsg: `${label}：没有禁用提示入口`,
  });
  await trigger.moveTo();
  await browser.waitUntil(
    () =>
      browser.execute(
        (hints) =>
          Array.from(document.querySelectorAll<HTMLElement>('[data-slot="tooltip-content"]')).some(
            (tip) => hints.some((hint) => (tip.innerText ?? "").includes(hint)),
          ),
        LOCKED_HINTS,
      ),
    { timeout: SURFACE_TIMEOUT_MS, timeoutMsg: `${label}：hover 后没有显示锁定原因` },
  );
}

/** Read whether the "Undo files" button in the dialog is enabled; null when the button is not found. */
function readConfirmEnabledInPage(confirmLabels: string[]): boolean | null {
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
  const confirm = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(
    (button) => confirmLabels.includes(button.innerText.trim()),
  );
  return confirm ? !confirm.disabled : null;
}

async function waitForConfirmEnabled(enabled: boolean, label: string) {
  let latest: boolean | null = null;
  await browser.waitUntil(
    async () => {
      latest = await browser.execute(readConfirmEnabledInPage, CONFIRM_LABELS);
      return latest === enabled;
    },
    {
      timeout: SURFACE_TIMEOUT_MS,
      timeoutMsg: `${label}：期望${enabled ? "可用" : "禁用"}，实际 ${String(latest)}`,
    },
  );
}

async function stopActiveWorkIfNeeded() {
  if (!(await getV4PaneSnapshot()).canStop) return;
  await clickV4Stop();
  await waitForV4Pane((snapshot) => !snapshot.canStop, "收尾 stop 后仍在运行", 30_000);
}

async function waitForIdle(timeoutMsg: string) {
  await waitForV4ConversationState((snapshot) => snapshot.state === "idle", timeoutMsg, 60_000);
}

async function waitForFileContent(expected: string) {
  await browser.waitUntil(
    async () => (await readFile(FILE_PATH, "utf8").catch(() => "")) === expected,
    { timeout: 60_000, timeoutMsg: `${FILE_PATH} 没有收敛到期望内容` },
  );
}

async function openMobileSession(taskId: string): Promise<{ browser: Browser; page: Page }> {
  const pairingUrl = await obtainUnreadPairingUrl(
    new URL(process.env.SPARK_WEB_REMOTE_CONTROL_URL!).origin,
  );
  const executablePath = process.env.SPARK_E2E_MOBILE_BROWSER_EXECUTABLE;
  const chrome = await chromium.launch({
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
    headless: true,
    args: ["--no-sandbox"],
  });
  const context = await chrome.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: "zh-CN",
  });
  await seedMobileFixtureLogin(context);
  const page = await context.newPage();
  const taskItem = `[data-testid="${testId(TID_TASK_ITEM, taskId)}"]`;
  await openMobilePairingPage(page, pairingUrl, {
    artifactDir: process.env.SPARK_E2E_ARTIFACT_DIR!,
    caseMarker: "SAL",
    phase: "session-locks",
    readySelector: taskItem,
  });
  await page.locator(taskItem).first().tap();
  await page.locator(`[data-session-id="${taskId}"]`).waitFor();
  await page.getByText(`${WRITE_MARKER}_DONE`).first().waitFor();
  return { browser: chrome, page };
}

async function openDesktopUndoPreview() {
  const clicked = await browser.execute(() => {
    const headerLabels = [
      "Expand changed files",
      "展开已更改文件",
      "Collapse changed files",
      "收起已更改文件",
    ];
    const header = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => headerLabels.includes(button.getAttribute("aria-label") ?? ""),
    );
    const undo = Array.from(
      header?.parentElement?.querySelectorAll<HTMLButtonElement>("button[title]") ?? [],
    ).find((button) => ["Undo", "撤销"].includes(button.getAttribute("title") ?? ""));
    if (!undo || undo.disabled) return false;
    undo.click();
    return true;
  });
  expect(clicked).toBe(true);
}

async function waitForDesktopSafePreview() {
  await browser.waitUntil(
    () =>
      browser.execute(() => {
        const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
        const text = dialog?.innerText ?? "";
        return /可安全撤销 1|Safe to undo 1/u.test(text);
      }),
    { timeout: SURFACE_TIMEOUT_MS, timeoutMsg: "解锁后文件撤销 preview 没有列出 1 个 safe 文件" },
  );
}

async function closeDesktopUndoPreview() {
  // The file summary's undo dialog has only one "Undo files" button; close it with Escape without triggering apply.
  await browser.keys("Escape");
  await browser.waitUntil(() => browser.execute(() => !document.querySelector('[role="dialog"]')), {
    timeout: SURFACE_TIMEOUT_MS,
    timeoutMsg: "Escape 后文件撤销 preview 没有关闭",
  });
}
