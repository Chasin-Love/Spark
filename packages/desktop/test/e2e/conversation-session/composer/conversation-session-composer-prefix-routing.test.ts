import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TID_V4_COMPOSER_INPUT } from "@spark/shared/test-ids";
import { DEFAULT_WORKSPACE, pinE2ELocale } from "#e2e/helpers/desktop-app";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";

const TEST_TIMEOUT_MS = 120000;
const TID_PROMPT_SUGGESTION_PANEL = "prompt-suggestion-panel";
const TID_PROMPT_SUGGESTION_OPTION = "prompt-suggestion-option";
const TID_PROMPT_SUGGESTION_STATUS = "prompt-suggestion-status";
const createdWorkspacePaths: string[] = [];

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

describe("会话区 Composer 前缀提示路由 E2E", () => {
  before(async function () {
    this.timeout(TEST_TIMEOUT_MS);

    await prepareV4ConversationE2E();
    // The first frame follows the host language, which is English on the mac runner; this spec asserts Chinese copy, so the language must be pinned.
    await pinE2ELocale("zh-CN");
  });

  beforeEach(async function () {
    this.timeout(TEST_TIMEOUT_MS);

    // The files and candidate fixtures belong to the project; a global new task switches to an uncategorized cwd and cannot read the files here.
    await startDraftFromProject(DEFAULT_WORKSPACE);
  });

  after(async () => {
    await Promise.all(
      createdWorkspacePaths.map((targetPath) => rm(targetPath, { recursive: true, force: true })),
    );
    await browser.electron.restoreAllMocks();
    // Fix reason: the task index sqlite is held by the host/service lifecycle; on Windows, deleting the whole appData in
    // the spec-level after hits a still-open -shm file. The global e2e
    // beforeSession resets the isolated HOME, and fallback cleanup after Electron exits is handled by the wdio lifecycle.
  });

  it("@ 聚合 plugin/file/session/whiteboard，/ 提示 command/skill/subagent，$ 兼容面板保留，且键盘选择写入正确 mention", async function () {
    this.timeout(TEST_TIMEOUT_MS);

    const runId = Date.now();
    const seed = {
      commandName: `e2e-cmd-${runId}`,
      directoryName: `e2e-route-dir-${runId}`,
      fileName: `e2e-route-file-${runId}.ts`,
      skillName: `e2e-skill-${runId}`,
      subagentName: `e2e-agent-${runId}`,
      whiteboardName: `e2e-route-board-${runId}`,
    };

    // The directory is now held by the CLI runtime. Writing the renderer store in the old test would be overwritten by the real load;
    // Prepare the files before cold start, ensuring the frozen directory of this round's prewarm contains these three kinds of candidates.
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE, {
      afterElectronProcessExit: async () => {
        await seedWorkspaceFileCandidates(seed);
        await seedPromptCatalogFiles(seed);
      },
    });
    await startDraftFromProject(DEFAULT_WORKSPACE);
    await createWhiteboard(seed.whiteboardName);

    await setComposerText(`@${seed.fileName}`);
    const atFilePanel = await waitForPanelSections("@", ["files"], "@ 文件候选面板没有打开");
    expect(optionTexts(atFilePanel).join("\n")).toContain(seed.fileName);
    assertPanelExcludesSections(atFilePanel, ["commands", "subagents", "skills"]);
    await browser.keys("Enter");
    await waitForComposerMarkdownContaining(
      seed.fileName,
      "@ 文件候选 Enter 后没有写入文件 mention markdown",
    );

    await setComposerText(`@${seed.directoryName}`);
    const atDirectoryPanel = await waitForPanelSections("@", ["files"], "@ 文件夹候选面板没有打开");
    expect(optionTexts(atDirectoryPanel).join("\n")).toContain(seed.directoryName);
    await browser.keys("Tab");
    await waitForComposerMarkdownContaining(
      `${seed.directoryName}/`,
      "@ 文件夹候选 Tab 后没有写入目录 mention markdown",
    );

    await setComposerText(`@${seed.whiteboardName}`);
    const atWhiteboardPanel = await waitForPanelSections(
      "@",
      ["whiteboards"],
      "@ 画板候选面板没有打开",
    );
    expect(optionTexts(atWhiteboardPanel).join("\n")).toContain(seed.whiteboardName);
    assertPanelExcludesSections(atWhiteboardPanel, ["commands", "subagents", "skills"]);

    // S01 semantics: `@` is always routed by plugins → files → sessions → whiteboards;
    // the current query hits only a Plugin, and after selection it is still written as the existing canonical plugin:// markdown.
    // The default-enabled official pure-content plugin skill-creator serves as the deterministic candidate; after selection the canonical plugin:// markdown is written.
    await setComposerText("@skill-creator");
    const atPluginPanel = await waitForPanelSections("@", ["plugins"], "@ plugin 候选面板没有打开");
    // The display name changes with the language; the selected canonical plugin identifier is still checked exactly below.
    expect(optionTexts(atPluginPanel).join("\n")).toMatch(/skill-creator|技能创建器/u);
    assertPanelExcludesSections(atPluginPanel, ["commands", "subagents", "skills"]);
    await browser.keys("Enter");
    await waitForComposerMarkdownContaining(
      "plugin://skill-creator@spark-plugins-official",
      "@ plugin 候选 Enter 后没有写入 canonical plugin mention markdown",
    );

    // After the candidate list is virtualized, the subagent with an empty query may not yet be mounted in the DOM;
    // use the prefix shared by the three disk fixtures to hit all three groups at once, still verifying the group order and exclusions exactly.
    await setComposerText("/e2e-");
    const slashPanel = await waitForPanelSections(
      "/",
      ["commands", "skills", "subagents"],
      "/ 候选面板没有打开",
    );
    assertPanelExcludesSections(slashPanel, ["files", "whiteboards"]);

    await setComposerText(`/${seed.commandName}`);
    // Reason for the fix: the subagent's keywords contain .md file paths, and the / panel does character-by-character subsequence matching on keywords;
    // when a path has both runId digits and scattered c/m/d characters, `/e2e-cmd-<runId>` also brings out the subagent with the same runId
    // (verify log: two groups, commands + subagents). This is the product's existing loose fuzzy matching, related to path length.
    // What this step verifies is "the target candidate is selected and Enter writes the correct mention", so wait for the target candidate to land in
    // the expected group in the selected state, rather than asserting the panel has only one group; the group composition is already covered by the `/e2e-` step above.
    await waitForSelectedOption(
      "/",
      "commands",
      `/${seed.commandName}`,
      "/ command 候选面板没有打开或目标候选未被选中",
    );
    await browser.keys("Enter");
    await waitForComposerMarkdown(
      `/${seed.commandName}`,
      "/ command 候选 Enter 后没有写入 slash command mention markdown",
    );

    await setComposerText(`/${seed.skillName}`);
    await waitForSelectedOption(
      "/",
      "skills",
      `$${seed.skillName}`,
      "/ skill 候选面板没有打开或目标候选未被选中",
    );
    await browser.keys("Enter");
    await waitForComposerMarkdownContaining(
      `$${seed.skillName}`,
      "/ skill 候选 Enter 后没有写入 skill mention markdown",
    );

    await setComposerText(`/${seed.subagentName}`);
    await waitForSelectedOption(
      "/",
      "subagents",
      seed.subagentName,
      "/ subagent 候选面板没有打开或目标候选未被选中",
    );
    await browser.keys("Tab");
    await waitForComposerMarkdown(
      `@${seed.subagentName}`,
      "/ subagent 候选 Tab 后没有写入 subagent mention markdown",
    );

    await setComposerText(`$${seed.skillName}`);
    const skillPanel = await waitForPanelSections("$", ["skills"], "$ skill 候选面板没有打开");
    expect(optionTexts(skillPanel).join("\n")).toContain(seed.skillName);
    assertPanelExcludesSections(skillPanel, ["files", "whiteboards", "commands", "subagents"]);
    await browser.keys("Enter");
    await waitForComposerMarkdownContaining(
      `$${seed.skillName}`,
      "$ skill 候选 Enter 后没有写入 skill mention markdown",
    );
  });
});

async function seedWorkspaceFileCandidates(seed: { directoryName: string; fileName: string }) {
  const directoryPath = join(DEFAULT_WORKSPACE, seed.directoryName);
  const filePath = join(DEFAULT_WORKSPACE, seed.fileName);
  await mkdir(directoryPath, { recursive: true });
  await writeFile(filePath, "export const e2eComposerPrefixRouting = true;\n", "utf-8");
  createdWorkspacePaths.push(directoryPath, filePath);
}

async function seedPromptCatalogFiles(seed: {
  commandName: string;
  skillName: string;
  subagentName: string;
}) {
  const files: Array<[string, string]> = [
    [
      join(DEFAULT_WORKSPACE, ".spark", "commands", `${seed.commandName}.md`),
      `---\ndescription: E2E prefix command\nargument-hint: [topic]\n---\nPrefix fixture $ARGUMENTS.\n`,
    ],
    [
      join(DEFAULT_WORKSPACE, ".spark", "skills", seed.skillName, "SKILL.md"),
      `---\nname: ${seed.skillName}\ndescription: E2E prefix skill\n---\nUse only for prefix routing.\n`,
    ],
    [
      join(DEFAULT_WORKSPACE, ".spark", "agents", `${seed.subagentName}.md`),
      `---\nname: ${seed.subagentName}\ndescription: E2E prefix subagent\ntools: Read\n---\nUse only for prefix routing.\n`,
    ],
  ];
  for (const [file, body] of files) {
    await mkdir(join(file, ".."), { recursive: true });
    await writeFile(file, body, "utf8");
    createdWorkspacePaths.push(file);
  }
}

async function createWhiteboard(name: string) {
  await browser.execute(
    (workspacePath, boardName) => {
      const store = (
        window as unknown as {
          __whiteboardStoreE2E: {
            getState(): {
              createBoard(params: { defaultNamePrefix: string; workspacePath: string }): {
                id: string;
              };
              renameBoard(params: { boardId: string; name: string; workspacePath: string }): void;
            };
          };
        }
      ).__whiteboardStoreE2E;
      const board = store
        .getState()
        .createBoard({ workspacePath, defaultNamePrefix: "E2E route board" });
      store.getState().renameBoard({ workspacePath, boardId: board.id, name: boardName });
    },
    DEFAULT_WORKSPACE,
    name,
  );
}

async function setComposerText(text: string) {
  await browser.waitUntil(
    async () =>
      browser.execute(
        (inputTestId, nextText) => {
          const input = document.querySelector<HTMLElement>(`[data-testid="${inputTestId}"]`) as
            | (HTMLElement & {
                __forgeLexicalInputE2E?: {
                  focus: () => void;
                  setText: (value: string) => void;
                };
              })
            | null;
          const bridge = input?.__forgeLexicalInputE2E;
          if (!bridge) {
            return false;
          }
          bridge.setText(nextText);
          bridge.focus();
          return true;
        },
        TID_V4_COMPOSER_INPUT,
        text,
      ),
    {
      timeout: 10000,
      timeoutMsg: `composer prefix routing: 输入框 E2E bridge 未就绪，无法输入 ${text}`,
    },
  );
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
      // Reason for the fix: on the CI runner Lexical text updates and suggestion filtering complete across frames.
      // Waiting only for trigger/options would read the previous frame's full panel, making query-specific assertions misjudge.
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

/** Wait until the target candidate appears in the specified group in the selected state (Enter/Tab act on it). */
async function waitForSelectedOption(
  trigger: string,
  sectionId: string,
  textIncludes: string,
  timeoutMsg: string,
) {
  await browser.waitUntil(
    async () => {
      const snapshot = await getPanelSnapshot();
      return (
        snapshot.trigger === trigger &&
        snapshot.options.some(
          (option) =>
            option.sectionId === sectionId && option.selected && option.text.includes(textIncludes),
        )
      );
    },
    { timeout: 15000, timeoutMsg },
  );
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

function assertPanelExcludesSections(snapshot: PanelSnapshot, excludedSectionIds: string[]) {
  const actualSectionIds = optionSectionIds(snapshot);
  for (const excluded of excludedSectionIds) {
    expect(actualSectionIds).not.toContain(excluded);
  }
}

async function waitForComposerMarkdown(expected: string, timeoutMsg: string) {
  await browser.waitUntil(async () => (await getComposerMarkdown()).trim() === expected, {
    timeout: 10000,
    timeoutMsg,
  });
}

async function waitForComposerMarkdownContaining(expected: string, timeoutMsg: string) {
  await browser.waitUntil(async () => (await getComposerMarkdown()).includes(expected), {
    timeout: 10000,
    timeoutMsg,
  });
}

function getComposerMarkdown(): Promise<string> {
  return browser.execute((inputTestId) => {
    const input = document.querySelector<HTMLElement>(`[data-testid="${inputTestId}"]`) as
      | (HTMLElement & {
          __forgeLexicalInputE2E?: { getText: () => string };
        })
      | null;
    return input?.__forgeLexicalInputE2E?.getText() ?? "";
  }, TID_V4_COMPOSER_INPUT);
}
