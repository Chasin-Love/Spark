import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";
import { skipOccupationOnboardingIfPresent } from "#e2e/helpers/occupation-onboarding";
import { prepareV4ConversationE2E, setV4ComposerText } from "#e2e/helpers/v4-conversation";

// gitignore parsing recognizes by line and the line-ending style does not affect the rules; always write \n to avoid a multi-line literal in the e2e source.
const LINE_SEP = "\n";

// E2E case for the .forgeignore single source of truth (spec 2026-08-07, added 2026-09-15, ZCT-2096811705629528064).
// Verify the complete interaction chain on a real Electron Desktop:
//   1. When the workspace has a .gitignore (containing obj/), the @ scan loads the rules only in memory and does not create .forgeignore,
//      obj/ is pruned as a whole tree, and files under obj are not searchable;
//   2. Manually create a .forgeignore to lift the exclusion rule (the settings entry is currently hidden, and file editing is the real user path),
//      after closing and reopening the @ panel and rescanning, files under obj become searchable again.
// The filter authority is fileService.listWorkspaceFiles in the services layer; this spec only collects evidence of the user-visible matrix.
const TEST_TIMEOUT_MS = 180000;
const TID_PROMPT_SUGGESTION_PANEL = "prompt-suggestion-panel";
const TID_PROMPT_SUGGESTION_OPTION = "prompt-suggestion-option";
const TID_PROMPT_SUGGESTION_STATUS = "prompt-suggestion-status";

interface PanelOptionSnapshot {
  id: string | null;
  index: number;
  sectionId: string | null;
  selected: boolean;
  text: string;
}

interface PanelSnapshot {
  options: PanelOptionSnapshot[];
  statuses: Array<{ sectionId: string | null; status: string | null; text: string }>;
  trigger: string | null;
}

// State the seed leaves to clean up: the new directory + the manually created .forgeignore + restoring the original content of .gitignore.
let seededDirs: string[] = [];
let createdForgeIgnore = false;
let originalGitignore: string | null = null;

describe("会话区 .forgeignore 工作区搜索忽略规则 E2E", () => {
  before(async function () {
    this.timeout(TEST_TIMEOUT_MS);
    // A new isolated profile first shows the career onboarding, and only after completing it can the file search scenario be entered.
    await skipOccupationOnboardingIfPresent();
    await prepareV4ConversationE2E();
  });

  beforeEach(async function () {
    this.timeout(TEST_TIMEOUT_MS);
    // Reason: a global new draft can inherit another project; the search fixture must bind to its actual project.
    await startDraftFromProject(DEFAULT_WORKSPACE);
  });

  after(async () => {
    await Promise.all(seededDirs.map((dir) => rm(dir, { recursive: true, force: true })));
    seededDirs = [];
    if (createdForgeIgnore) {
      await rm(join(DEFAULT_WORKSPACE, ".forgeignore"), { force: true });
      createdForgeIgnore = false;
    }
    const gitignorePath = join(DEFAULT_WORKSPACE, ".gitignore");
    if (originalGitignore === null) {
      await rm(gitignorePath, { force: true });
    } else {
      await writeFile(gitignorePath, originalGitignore, "utf-8");
    }
    originalGitignore = null;
    await browser.electron.restoreAllMocks();
  });

  it("@ 按内存规则剪枝且不创建 .forgeignore；手动规则文件仍生效", async function () {
    this.timeout(TEST_TIMEOUT_MS);

    const runId = Date.now();
    const marker = `zci-e2e-${runId}`;
    const objFileRelPath = join("obj", "Debug", `${marker}.cs`);
    const srcFileRelPath = join("src", `${marker}.ts`);

    // Seed: merge-write into .gitignore (keep the original content, restore in after), and put one marker file each in obj and src.
    const gitignorePath = join(DEFAULT_WORKSPACE, ".gitignore");
    originalGitignore = await readFile(gitignorePath, "utf-8").catch(() => null);
    const baseGitignore = originalGitignore ?? "";
    if (!/^obj\/$/m.test(baseGitignore)) {
      await writeFile(
        gitignorePath,
        `${baseGitignore}${baseGitignore.endsWith("\n") || !baseGitignore ? "" : "\n"}obj/\n`,
        "utf-8",
      );
    }
    const objDir = join(DEFAULT_WORKSPACE, "obj");
    const srcDir = join(DEFAULT_WORKSPACE, "src");
    await mkdir(join(objDir, "Debug"), { recursive: true });
    await mkdir(srcDir, { recursive: true });
    await writeFile(join(DEFAULT_WORKSPACE, objFileRelPath), `// ${marker}\n`, "utf-8");
    await writeFile(join(DEFAULT_WORKSPACE, srcFileRelPath), `// ${marker}\n`, "utf-8");
    seededDirs.push(objDir, srcDir);

    // 1) Default pruning: the src marker is searchable (proving the panel and index work), and obj/Debug is not searchable (the in-memory rule takes effect).
    await setV4ComposerText(`@${marker}`);
    const visiblePanel = await waitForPanelSections("@", ["files"], "@ 文件候选面板没有打开");
    expect(visiblePanel.options.map((o) => o.text).join("\n")).toContain(`${marker}.ts`);
    await setV4ComposerText(`@${marker}.cs`);
    await waitForPanelNoOptionContaining("obj/Debug", "obj/ 下被忽略文件不应进入候选");

    // While the management entry is hidden, search must not create a config file in the workspace automatically.
    const forgeIgnorePath = join(DEFAULT_WORKSPACE, ".forgeignore");
    await expect(stat(forgeIgnorePath)).rejects.toMatchObject({ code: "ENOENT" });

    // 2) Manually create the rule file to lift obj/: the settings entry is currently hidden (HIDDEN_SETTINGS_SECTIONS),
    // and the real user path is to edit .forgeignore directly; writing an empty rule is equivalent to "delete all exclusion rules".
    // Use an array join to write content ending in a literal "\n", to avoid a string literal spanning lines.
    await writeFile(forgeIgnorePath, ["# emptied by e2e", ""].join(LINE_SEP), "utf-8");
    createdForgeIgnore = true;

    // 3) The lifted rule takes effect: first type plain text to close the @ panel (the local 30s TTL cache has been removed - the panel
    // is cleaned up on close and always rescans on reopen, updated in spec 2026-08-26, 2026-09-15), then deliberately reuse
    // exactly the same query as step 2 to verify the new rule: if the cache semantics regress (the miss-refresh dedup would block
    // a rescan of the same query), this assertion fails, giving regression protection.
    // Note the close step must not be skipped: the @ query text of step 2 is still in the input box, and the panel's
    // enabled never turned false, so without a "close -> reopen" cycle it would not re-read the index.
    // On the second open of the panel in the same session the plugins/skills sections are already cached and ready, so only assert that the files section contains the target.
    await setV4ComposerText("refresh-panel");
    await setV4ComposerText(`@${marker}.cs`);
    await waitForPanelFilesOptionContaining(
      `${marker}.cs`,
      "删除规则后 obj/Debug 下文件未恢复可搜",
    );
  });
});

// The same positive assertion as the filter spec: the panel trigger hits, the files section appears and its candidates are non-empty.
async function waitForPanelSections(
  trigger: string,
  expectedSectionIds: string[],
  timeoutMsg: string,
) {
  let latest: PanelSnapshot | null = null;
  await browser.waitUntil(
    async () => {
      latest = await getPanelSnapshot();
      return (
        latest.trigger === trigger &&
        latest.options.length > 0 &&
        arraysEqual(optionSectionIds(latest), expectedSectionIds)
      );
    },
    { timeout: 15000, timeoutMsg },
  );
  return latest ?? getPanelSnapshot();
}

function optionSectionIds(snapshot: PanelSnapshot): string[] {
  return Array.from(new Set(snapshot.options.map((option) => option.sectionId ?? "?")));
}

// Wait for the files section to show a candidate containing the needle; do not restrict whether other sections are visible at the same time.
async function waitForPanelFilesOptionContaining(needle: string, timeoutMsg: string) {
  await browser.waitUntil(
    async () => {
      const snapshot = await getPanelSnapshot();
      if (snapshot.trigger !== "@") {
        return false;
      }
      return snapshot.options
        .filter((option) => option.sectionId === "files")
        .some((option) => option.text.includes(needle));
    },
    { timeout: 15000, timeoutMsg },
  );
}

function arraysEqual(left: string[], right: string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

// The same exclusion assertion as the filter spec: after two consecutive identical frame snapshots of the panel, the files candidates must not contain the needle.
async function waitForPanelNoOptionContaining(needle: string, timeoutMsg: string) {
  let previous: PanelSnapshot | null = null;
  let stable: PanelSnapshot | null = null;
  await browser.waitUntil(
    async () => {
      const snapshot = await getPanelSnapshot();
      const signature = panelSignature(snapshot);
      const previousSignature = previous ? panelSignature(previous) : null;
      previous = snapshot;
      if (previousSignature !== null && previousSignature === signature) {
        stable = snapshot;
        return true;
      }
      return false;
    },
    { timeout: 15000, timeoutMsg: `${timeoutMsg}（候选面板持续抖动，无法判定稳定终态）` },
  );
  const finalSnapshot = stable ?? previous ?? (await getPanelSnapshot());
  const finalTexts = finalSnapshot.options
    .filter((option) => option.sectionId === "files")
    .map((option) => option.text);
  if (finalTexts.some((text) => text.includes(needle))) {
    throw new Error(
      `${timeoutMsg}（needle="${needle}"，实际 files 候选：${JSON.stringify(finalTexts)}）`,
    );
  }
}

function panelSignature(snapshot: PanelSnapshot): string {
  const filesStatuses = snapshot.statuses
    .filter((entry) => entry.sectionId === "files")
    .map((entry) => `${entry.status ?? "?"}:${entry.text}`)
    .join("|");
  const filesOptions = snapshot.options
    .filter((option) => option.sectionId === "files")
    .map((option) => option.text)
    .join("|");
  return `trigger=${snapshot.trigger ?? "?"};filesStatus=${filesStatuses};filesOptions=${filesOptions}`;
}

function getPanelSnapshot(): Promise<PanelSnapshot> {
  return browser.execute(
    (panelTestId, optionPrefix, statusPrefix) => {
      const panel = document.querySelector<HTMLElement>(`[data-testid="${panelTestId}"]`);
      const options = Array.from(
        panel?.querySelectorAll<HTMLElement>(`[data-testid^="${optionPrefix}-"]`) ?? [],
      ).map((element) => ({
        id: element.getAttribute("data-option-id"),
        index: Number(element.getAttribute("data-option-index") ?? "0"),
        sectionId: element.getAttribute("data-section-id"),
        selected: element.getAttribute("data-selected") === "true",
        text: (element.innerText || element.textContent || "").replace(/\u00a0/g, " ").trim(),
      }));
      const statuses = Array.from(
        panel?.querySelectorAll<HTMLElement>(`[data-testid^="${statusPrefix}-"]`) ?? [],
      ).map((element) => ({
        sectionId: element.getAttribute("data-section-id"),
        status: element.getAttribute("data-status"),
        text: (element.innerText || element.textContent || "").replace(/\u00a0/g, " ").trim(),
      }));
      return {
        options,
        statuses,
        trigger: panel?.getAttribute("data-trigger") ?? null,
      };
    },
    TID_PROMPT_SUGGESTION_PANEL,
    TID_PROMPT_SUGGESTION_OPTION,
    TID_PROMPT_SUGGESTION_STATUS,
  );
}
