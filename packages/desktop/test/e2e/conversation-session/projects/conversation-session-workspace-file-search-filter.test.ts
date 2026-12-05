import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E, setV4ComposerText } from "#e2e/helpers/v4-conversation";

// E2E case for catalog SFF01（Workspace File Search Default Filter）。
// Verify the visibility boundary of the default @ file candidate filter matrix on a real Electron Desktop:
//   - A descendant of a hidden directory is searchable: .github/workflows/<marker>.yml appears
//   - An overly broad directory is let through: build/<marker>.txt appears
//   - .env.* is excluded by default: .env.<marker> does not appear
//   - node_modules is excluded by default: node_modules/<pkg>/<marker>.js does not appear
// The filter authority lives entirely in the service layer (packages/services/src/file/workspaceFileMentionFilter.ts),
// and the UI keeps no second blacklist; this spec only collects evidence of the matrix the end user sees, and triggers no provider request.
const TEST_TIMEOUT_MS = 120000;
const TID_PROMPT_SUGGESTION_PANEL = "prompt-suggestion-panel";
const TID_PROMPT_SUGGESTION_OPTION = "prompt-suggestion-option";
const TID_PROMPT_SUGGESTION_STATUS = "prompt-suggestion-status";

const createdPaths: string[] = [];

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

describe("会话区 Workspace 文件搜索默认过滤矩阵 E2E", () => {
  before(async function () {
    this.timeout(TEST_TIMEOUT_MS);

    await prepareV4ConversationE2E();
  });

  beforeEach(async function () {
    this.timeout(TEST_TIMEOUT_MS);

    // Reason: a global new draft can inherit another project; the search fixture must bind to its actual project.
    await startDraftFromProject(DEFAULT_WORKSPACE);
  });

  after(async () => {
    await Promise.all(
      createdPaths.map((targetPath) => rm(targetPath, { recursive: true, force: true })),
    );
    await browser.electron.restoreAllMocks();
  });

  it("@ files 候选默认过滤：隐藏目录后代可搜、build 放开、node_modules 与 .env 排除", async function () {
    this.timeout(TEST_TIMEOUT_MS);

    // A unique marker prevents cross-spec / history seed interference.
    const runId = Date.now();
    const marker = `sff-e2e-${runId}`;
    const seed = {
      envFileName: `.env.${marker}`,
      hiddenWorkflowRelPath: join(".github", "workflows", `${marker}.yml`),
      buildFileRelPath: join("build", `${marker}.txt`),
      nodeModulesFileRelPath: join("node_modules", "sff-e2e-pkg", `${marker}.js`),
    };

    await seedWorkspaceFileFilterCandidates(seed);

    // A descendant of a hidden directory: .github/workflows/<marker>.yml must be searchable
    await setV4ComposerText(`@${marker}.yml`);
    const hiddenPanel = await waitForPanelSections("@", ["files"], "@ 文件候选面板没有打开");
    expect(optionSectionIds(hiddenPanel)).toEqual(["files"]);
    expect(optionTexts(hiddenPanel).join("\n")).toContain(`${marker}.yml`);

    // An overly broad directory is let through: build/<marker>.txt must be searchable
    await setV4ComposerText(`@${marker}.txt`);
    const buildPanel = await waitForPanelSections("@", ["files"], "@ build 文件候选面板没有打开");
    expect(optionTexts(buildPanel).join("\n")).toContain(`${marker}.txt`);

    // node_modules is excluded by default: node_modules/<pkg>/<marker>.js is not searchable
    // The needle uses the package directory name sff-e2e-pkg (which exists only under node_modules), so a bare marker does not wrongly match other candidates.
    await setV4ComposerText(`@${marker}.js`);
    await waitForPanelNoOptionContaining("sff-e2e-pkg", "node_modules 文件不应进入候选");

    // .env.* is excluded by default: .env.<marker> is not searchable
    await setV4ComposerText(`@${marker}`);
    await waitForPanelNoOptionContaining(`.env.${marker}`, ".env 文件不应进入候选");
  });
});

async function seedWorkspaceFileFilterCandidates(seed: {
  envFileName: string;
  hiddenWorkflowRelPath: string;
  buildFileRelPath: string;
  nodeModulesFileRelPath: string;
}) {
  const envFilePath = join(DEFAULT_WORKSPACE, seed.envFileName);
  const hiddenWorkflowPath = join(DEFAULT_WORKSPACE, seed.hiddenWorkflowRelPath);
  const buildFilePath = join(DEFAULT_WORKSPACE, seed.buildFileRelPath);
  const nodeModulesFilePath = join(DEFAULT_WORKSPACE, seed.nodeModulesFileRelPath);

  await mkdir(join(DEFAULT_WORKSPACE, ".github", "workflows"), { recursive: true });
  await mkdir(join(DEFAULT_WORKSPACE, "build"), { recursive: true });
  await mkdir(join(DEFAULT_WORKSPACE, "node_modules", "sff-e2e-pkg"), {
    recursive: true,
  });

  // The marker is put in the content for reuse if a content assertion is needed in future; for now candidate assertions use only the file name.
  await writeFile(envFilePath, `MARKER=${Date.now()}\n`, "utf-8");
  await writeFile(hiddenWorkflowPath, `name: ${Date.now()}\n`, "utf-8");
  await writeFile(buildFilePath, `sff e2e build marker ${Date.now()}\n`, "utf-8");
  await writeFile(nodeModulesFilePath, `export const sffMarker = ${Date.now()};\n`, "utf-8");

  createdPaths.push(envFilePath, hiddenWorkflowPath, buildFilePath, nodeModulesFilePath);
}

async function waitForPanelSections(
  trigger: string,
  expectedSectionIds: string[],
  timeoutMsg: string,
) {
  let latest: PanelSnapshot | null = null;
  await browser.waitUntil(
    async () => {
      latest = await getPanelSnapshot();
      // Fix reason: on the CI runner the Lexical text update and the suggestion filter complete across frames.
      // Waiting only for trigger/options would read the full panel of the previous frame, making query-specific assertions misjudge.
      return (
        latest.trigger === trigger &&
        latest.options.length > 0 &&
        arraysEqual(optionSectionIds(latest), expectedSectionIds)
      );
    },
    {
      timeout: 15000,
      timeoutMsg,
    },
  );
  return latest ?? getPanelSnapshot();
}

// Default exclusion assertions.
// Design basis: mentionSearch's buildVisibleMentionGroups drops a section that is "not loading + no item + no error",
// so when a query correctly hits 0 files, the whole files section disappears (neither a status row nor an option row).
// Therefore judging that the exclusion works cannot depend on "the files section appears and does not contain the needle" - the section not appearing is itself the signal that the exclusion works.
// Key premise: the first two positive assertions of this spec (.yml / .txt) have already triggered listWorkspaceFiles and cached the index, and the later negative query
// results are almost instant; here "two consecutive frame snapshots are identical" decides stability, and then it asserts that no files candidate contains the needle.
async function waitForPanelNoOptionContaining(needle: string, timeoutMsg: string) {
  let previous: PanelSnapshot | null = null;
  let stable: PanelSnapshot | null = null;
  await browser.waitUntil(
    async () => {
      const snapshot = await getPanelSnapshot();
      // Compare by the signature of option + section, ignoring meaningless jitter such as selected/index.
      const signature = panelSignature(snapshot);
      const previousSignature = previous ? panelSignature(previous) : null;
      previous = snapshot;
      if (previousSignature !== null && previousSignature === signature) {
        stable = snapshot;
        return true;
      }
      return false;
    },
    {
      timeout: 10000,
      timeoutMsg: `${timeoutMsg}（候选面板持续抖动，无法判定稳定终态）`,
    },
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

// Panel stability signature: the status set of the files section + the text list of files candidates.
// When an exclusion query hits 0 files the files section is dropped by buildVisibleMentionGroups,
// and the signature is then a stable empty string; when files are hit the signature also stops changing once it settles with the candidates.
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

function arraysEqual(left: string[], right: string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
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

function optionSectionIds(snapshot: PanelSnapshot) {
  return [
    ...new Set(
      snapshot.options
        .map((item) => item.sectionId)
        .filter((value): value is string => Boolean(value)),
    ),
  ];
}

function optionTexts(snapshot: PanelSnapshot) {
  return snapshot.options.map((option) => option.text);
}
