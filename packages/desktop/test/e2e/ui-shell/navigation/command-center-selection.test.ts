import { restartIntoWorkspacePreservingProfile } from "#e2e/helpers/model-provider-restart-runtime";
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isE2EHomeDirName } from "#e2e/helpers/e2e-runtime-paths";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_WORKSPACE, waitForWorkspaceApp } from "#e2e/helpers/desktop-app";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";

const itemSelector = '[role="dialog"] [cmdk-item]';
const inputSelector = '[role="dialog"] [cmdk-input]';
const duplicateTitle = "E2E_COMMAND_CENTER_DUPLICATE";

describe("Command Center 重名任务选中", () => {
  afterEach(async () => {
    const state = await browser.execute(() => ({
      dialog: document.querySelector('[role="dialog"]')?.textContent,
      tasks: Array.from(document.querySelectorAll("[data-task-item-key]")).map(
        (row) => row.textContent,
      ),
      tabs: (
        window as typeof window & { __forgeTabStoreE2E?: { getState(): unknown } }
      ).__forgeTabStoreE2E?.getState(),
    }));
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "command-center-state.json"),
      JSON.stringify(state, null, 2),
    );
  });

  before(async () => {
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 45_000);
    const home = process.env.SPARK_E2E_HOME_DIR;
    // Accept both the unified runner's and the old manual entry's isolated HOME; writing to the daily user directory is forbidden.
    if (
      !home ||
      !(isE2EHomeDirName(basename(home)) || basename(home).startsWith("forge-command-center-"))
    ) {
      throw new Error("需要隔离 E2E HOME");
    }
    // Pure list fixture: prepare same-named tasks in the isolated index, without restoring synthetic sessions or sending model requests.
    // node:sqlite only offers a synchronous interface; close the connection right after the short transaction ends.
    const db = new DatabaseSync(join(home, ".spark/v2/tasks-index.sqlite"));
    try {
      const now = Date.now();
      const insert = db.prepare(`
        INSERT INTO tasks (
          workspace_key, workspace_path, task_id, title, created_at, updated_at, provider,
          host_id, root_path, cli_title, cli_title_source, cli_created_at,
          cli_updated_at, cli_last_outcome, cli_deleted, handoff_pending, meta_json
        ) VALUES (?, ?, ?, ?, ?, ?, 'glm', 'local', ?, ?, 'custom', ?, ?, 'completed', 0, 8, ?)
      `);
      db.exec("BEGIN IMMEDIATE");
      for (let index = 0; index < 4; index++) {
        const title = index === 2 ? "E2E_COMMAND_CENTER_OTHER" : duplicateTitle;
        const timestamp = now - index * 1000;
        const taskId = `e2e-command-center-${index}`;
        insert.run(
          DEFAULT_WORKSPACE,
          DEFAULT_WORKSPACE,
          taskId,
          title,
          timestamp,
          timestamp,
          DEFAULT_WORKSPACE,
          title,
          timestamp,
          timestamp,
          JSON.stringify({
            taskId,
            traceId: `trace-${taskId}`,
            title,
            workspacePath: DEFAULT_WORKSPACE,
            createdAt: timestamp,
            updatedAt: timestamp,
            mode: "build",
            provider: "glm",
            status: "completed",
          }),
        );
      }
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    // Writing SQLite directly publishes no task delta; restart the Host holding the source snapshot so the new fixture is read.
    await restartIntoWorkspacePreservingProfile(DEFAULT_WORKSPACE);
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 45_000);
  });

  it("CC-SELECT-01：三个重名最近任务仅高亮鼠标/键盘指向的一行", async () => {
    // Recent tasks filter by the current project; the first launch's global draft does not belong to the index fixture's project.
    await startDraftFromProject(DEFAULT_WORKSPACE);
    const evidence = [];
    for (const theme of ["zai-light", "zai-dark"]) {
      await browser.execute((value) => {
        const actions = (
          window as typeof window & {
            __testActions?: { setTheme(theme: string): void };
          }
        ).__testActions;
        if (!actions) throw new Error("缺少主题测试入口");
        actions.setTheme(value);
      }, theme);
      await $('[data-testid="sidebar-search-open"]').click();
      await $(inputSelector).waitForDisplayed();
      await $('[role="dialog"]')
        .$('.//button[@role="tab" and (normalize-space(.)="任务" or normalize-space(.)="Tasks")]')
        .click();
      await browser.waitUntil(async () => (await $$(itemSelector).length) === 4, {
        timeout: 5000,
        timeoutMsg: "最近任务应显示四条隔离索引 fixture",
      });
      const rows = await $$(itemSelector);
      expect(await rows[0]!.getText()).toContain(duplicateTitle);
      expect(await rows[1]!.getText()).toContain(duplicateTitle);
      expect(await rows[3]!.getText()).toContain(duplicateTitle);
      for (const width of ["", "360px"]) {
        // A narrow container verifies the shared panel; it does not claim to cover the phone shared-host connection.
        await browser.execute((value) => {
          (document.querySelector('[role="dialog"]') as HTMLElement).style.maxWidth = value;
        }, width);
        for (const index of [0, 1, 3, 2]) {
          await rows[index]!.moveTo();
          await expectOnlySelected(index);
        }
        await $(inputSelector).click();
        await browser.keys("Home");
        await expectOnlySelected(0);
        await browser.keys("ArrowDown");
        await expectOnlySelected(1);
        await browser.keys("ArrowUp");
        await expectOnlySelected(0);
        evidence.push({ theme, width: width || "default", selected: await readSelected() });
      }
      await browser.keys("Escape");
    }
    await writeFile(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "command-center-selection.json"),
      JSON.stringify(evidence, null, 2),
    );
  });
});

async function readSelected() {
  return browser.execute(
    (selector) =>
      Array.from(document.querySelectorAll(selector))
        .map((row, index) => ({ index, selected: row.getAttribute("aria-selected") }))
        .filter((row) => row.selected === "true")
        .map((row) => row.index),
    itemSelector,
  );
}

async function expectOnlySelected(index: number) {
  await browser.waitUntil(
    async () => JSON.stringify(await readSelected()) === JSON.stringify([index]),
    {
      timeout: 3000,
      timeoutMsg: `仅第 ${index} 行应处于选中态`,
    },
  );
}
