// O16: after a full restart of Electron / Host / CLI, the file change summary of a completed turn still needs to be cold-materialized from persisted data.
// This case covers only local desktop-continuous + a single Write; multi-file, reverted, remote/replayable
// continue to be covered by O10-O14 and the corresponding focused tests, to avoid mixing different recovery semantics into one window-level evidence.
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { clearAppData, DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";
import {
  getV4PaneSnapshot,
  prepareV4ConversationE2E,
  selectV4TaskById,
  sendV4Prompt,
  switchV4Mode,
  waitForV4Pane,
  waitForV4TimelineContaining,
} from "#e2e/helpers/v4-conversation";

const CASE_ROOT = join(DEFAULT_WORKSPACE, "file-summary-cold-start-e2e");
const RELATIVE_PATH = "file-summary-cold-start-e2e/summary.txt";
const FILE_PATH = join(DEFAULT_WORKSPACE, RELATIVE_PATH);
const REQUEST_MARKER = "E2E_FILE_SUMMARY_COLD_START";
const FINAL_MARKER = "E2E_FILE_SUMMARY_COLD_START_OK";

interface FileSummarySnapshot {
  expanded: boolean;
  headerText: string;
  pathVisible: boolean;
}

describe("O16 cold start 文件变更摘要", () => {
  afterEach(async () => {
    await rm(CASE_ROOT, { force: true, recursive: true });
  });

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("单次 Write 完成后完整冷启动仍显示相同摘要并可展开文件", async function () {
    this.timeout(240000);
    await rm(CASE_ROOT, { force: true, recursive: true });
    await prepareV4ConversationE2E();
    await switchV4Mode("yolo");

    const prompt = `${REQUEST_MARKER}: create ${RELATIVE_PATH} with the requested fixture content.`;
    await sendV4Prompt(prompt);
    await waitForV4TimelineContaining(FINAL_MARKER, 90000);
    await waitForFileContent("cold-summary-line-1\ncold-summary-line-2\n");
    await waitForV4Pane(
      (snapshot) => !snapshot.canStop,
      "文件摘要 cold-start case 完成后没有回到 idle",
      60000,
    );

    const liveSummary = await waitForFileSummary();
    expect(liveSummary.headerText).toMatch(/1 (file changed|个文件已更改)/);
    expect(liveSummary.headerText).toContain("+2");
    expect(liveSummary.headerText).toContain("-0");

    const sessionId = (await getV4PaneSnapshot()).sessionId;
    if (!sessionId || sessionId === "draft") {
      throw new Error(`文件摘要 case 没有真实 sessionId: ${sessionId ?? "null"}`);
    }

    // Reason for the fix: a renderer reload may still reuse CLI in-memory events and cannot reproduce this bug; reloadSession
    // restarts Electron, Host and CLI together, forcing the summary to be recovered only from the transcript + workspace checkpoint.
    await reloadAppAndRestoreV4Session(sessionId);
    await waitForV4TimelineContaining(FINAL_MARKER, 60000);

    const coldSummary = await waitForFileSummary();
    expect(coldSummary.headerText).toBe(liveSummary.headerText);
    expect(coldSummary.expanded).toBe(false);

    await expandFileSummary();
    const expandedSummary = await waitForFileSummary(true);
    expect(expandedSummary.pathVisible).toBe(true);
    expect(expandedSummary.headerText).toBe(liveSummary.headerText);
    expect((await getV4PaneSnapshot()).sessionId).toBe(sessionId);
  });
});

async function waitForFileContent(expected: string) {
  await browser.waitUntil(
    async () => (await readFile(FILE_PATH, "utf8").catch(() => "")) === expected,
    {
      timeout: 60000,
      timeoutMsg: `${FILE_PATH} 没有收敛到期望内容`,
    },
  );
}

async function waitForFileSummary(expectExpanded = false): Promise<FileSummarySnapshot> {
  let latest: FileSummarySnapshot | null = null;
  await browser.waitUntil(
    async () => {
      latest = await readFileSummary();
      return Boolean(
        latest && latest.expanded === expectExpanded && (!expectExpanded || latest.pathVisible),
      );
    },
    {
      timeout: 30000,
      timeoutMsg: expectExpanded
        ? `文件摘要展开后没有显示 ${RELATIVE_PATH}`
        : "没有找到已完成轮次的文件变更摘要卡片",
    },
  );
  if (!latest) throw new Error("文件变更摘要快照为空");
  return latest;
}

function readFileSummary(): Promise<FileSummarySnapshot | null> {
  return browser.execute((relativePath) => {
    const expandLabels = new Set(["Expand changed files", "展开已更改文件"]);
    const collapseLabels = new Set(["Collapse changed files", "收起已更改文件"]);
    const header = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => {
        const label = button.getAttribute("aria-label") ?? "";
        return expandLabels.has(label) || collapseLabels.has(label);
      },
    );
    if (!header) return null;
    const card = header.parentElement?.parentElement;
    const label = header.getAttribute("aria-label") ?? "";
    return {
      expanded: collapseLabels.has(label),
      headerText: (header.innerText ?? "").replace(/\u00a0/g, " ").trim(),
      // FileDisplayInline splits the directory and file name into two text nodes, so continuous innerText cannot be used
      // to match a relative path; the detail row's title keeps the full path, which happens to prove that the detail query has returned the target file.
      pathVisible: Boolean(
        card &&
        Array.from(card.querySelectorAll<HTMLElement>("[title]")).some((element) =>
          (element.getAttribute("title") ?? "").endsWith(relativePath),
        ),
      ),
    };
  }, RELATIVE_PATH);
}

async function expandFileSummary() {
  const clicked = await browser.execute(() => {
    const labels = new Set(["Expand changed files", "展开已更改文件"]);
    const header = Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
      (button) => labels.has(button.getAttribute("aria-label") ?? ""),
    );
    header?.click();
    return Boolean(header);
  });
  expect(clicked).toBe(true);
}

async function reloadAppAndRestoreV4Session(sessionId: string) {
  await browser.reloadSession();
  await waitForRendererAfterReloadSession();
  // After reloadSession the Electron service bridge may recover later than the renderer DOM; the product evidence here
  // depends only on the renderer → Host → CLI chain, and waiting directly for the task item to be clickable avoids a false failure from bridge reconnect.
  await selectV4TaskById(sessionId);
  await waitForV4Pane(
    (snapshot) => snapshot.sessionId === sessionId,
    `CLI cold restart 后没有恢复 session ${sessionId}`,
    60000,
  );
}

async function waitForRendererAfterReloadSession() {
  await browser.waitUntil(
    async () => {
      try {
        const puppeteer = await browser.getPuppeteer();
        const rendererTarget = puppeteer
          .targets()
          .filter((target) => isRendererUrl(target.url()))
          .at(-1);
        const targetId = rendererTarget
          ? ((rendererTarget as unknown as { _targetId?: string })._targetId ?? null)
          : null;
        if (!targetId) return false;
        await browser.switchToWindow(targetId);
        return true;
      } catch {
        // After reloadSession the old CDP websocket briefly disconnects; waiting for the new renderer target is enough.
        return false;
      }
    },
    {
      timeout: 30000,
      interval: 250,
      timeoutMsg: "CLI cold restart 后没有找到 renderer target",
    },
  );
}

function isRendererUrl(url: string) {
  try {
    return new URL(url).pathname.endsWith("/renderer/index.html");
  } catch {
    return false;
  }
}
