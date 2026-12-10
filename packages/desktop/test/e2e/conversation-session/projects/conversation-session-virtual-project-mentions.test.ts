import { execFile } from "node:child_process";
import { isE2EHomeDirName } from "#e2e/helpers/e2e-runtime-paths";
import { promisify } from "node:util";
import { selectNativeProjectDirectories } from "#e2e/helpers/project-sidebar";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mkdir, writeFile } from "node:fs/promises";
import {
  TID_V4_COMPOSER_INPUT,
  TID_V4_COMPOSER_SEND,
  TID_COMPOSER_WORKSPACE_TRIGGER,
  TID_PROMPT_SUGGESTION_PANEL,
  TID_TASK_ITEM,
  TID_CONFIRM_DIALOG_CONFIRM,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  setInputValueByTestIdDom,
  waitForWorkspaceApp,
  DEFAULT_WORKSPACE,
} from "#e2e/helpers/desktop-app";

// Fix reason: a Windows path contains backslashes, and splicing it directly into the quoted string of a CSS attribute selector makes it be treated as a CSS escape
// (such as `\U`, `\e2e`), so the selector cannot match the real DOM data-option-id; here the backslash and double quote are escaped.
const cssString = (value: string) => value.replace(/[\\"]/g, "\\$&");

describe("虚拟项目 Composer 候选", () => {
  after(async () => {
    await clearAppData();
  });
  it("VP14：多 root 文件分别可选，# 在全局草稿显示已有项目任务", async () => {
    await waitForWorkspaceApp(DEFAULT_WORKSPACE, 45_000);
    const home = process.env.SPARK_E2E_HOME_DIR!;
    // Accept the isolated HOME of both the unified runner and the old manual entry, and forbid writing to the everyday user directory.
    if (
      !home ||
      // Fix reason: the Windows CI single WDIO job uses the default `.e2e-home` (no runId suffix), and the old prefix
      // `.e2e-home-` misjudged the isolated HOME as an everyday directory; switch to isE2EHomeDirName, accepting only the two layouts `.e2e-home` and `.e2e-home-*`.
      !(isE2EHomeDirName(basename(home)) || basename(home).startsWith("forge-virtual-project-e2e-"))
    )
      throw new Error("隔离 HOME required");
    const roots = [join(home, "E2E_VP14_A"), join(home, "E2E_VP14_B")];
    for (const root of roots) {
      await mkdir(join(root, "src"), { recursive: true });
      await writeFile(join(root, "src", "same.ts"), "export const same = 1;\n");
    }
    await promisify(execFile)("git", ["init", "--initial-branch=main", roots[0]!]);
    const initialProject = await $(`[data-testid="${TID_COMPOSER_WORKSPACE_TRIGGER}"]`).getText();
    expect(await $('[data-testid="composer-edit-project"]').isExisting()).toBe(false);
    await openComposerProjectEditor();
    await $('[data-testid="virtual-project-name"]').setValue("E2E_COMPOSER_CANCELLED");
    await $('//button[normalize-space(.)="Cancel" or normalize-space(.)="取消"]').click();
    await $('[data-testid="virtual-project-name"]').waitForDisplayed({ reverse: true });
    expect(await $('[data-project-name="E2E_COMPOSER_CANCELLED"]').isExisting()).toBe(false);
    expect(await $(`[data-testid="${TID_COMPOSER_WORKSPACE_TRIGGER}"]`).getText()).toBe(
      initialProject,
    );
    await openComposerProjectEditor();
    await $('[data-testid="virtual-project-name"]').setValue("E2E_VP14_PROJECT");
    for (const root of roots) {
      await chooseProjectRoot(root);
    }
    await $('[data-testid="virtual-project-save"]').click();
    await $('[data-testid="project-folder-trust-confirm"]').waitForDisplayed();
    await $('[data-testid="project-folder-trust-confirm"]').click();
    const project = $('[data-project-name="E2E_VP14_PROJECT"]');
    await project.waitForDisplayed();
    // PCD01: after a project is created successfully in a draft the new project is selected automatically, and cancel keeps the original selection.
    await browser.waitUntil(async () =>
      (await $(`[data-testid="${TID_COMPOSER_WORKSPACE_TRIGGER}"]`).getText()).includes(
        "E2E_VP14_PROJECT",
      ),
    );
    await project.$('[data-testid="virtual-project-create-task"]').click();
    const input = $(`[data-testid="${TID_V4_COMPOSER_INPUT}"]`);
    await input.waitForDisplayed();
    const workspaceTrigger = $(`[data-testid="${TID_COMPOSER_WORKSPACE_TRIGGER}"]`);
    for (const theme of ["zai-light", "zai-dark"]) {
      await browser.execute(
        (theme) =>
          (
            window as Window & { __testActions?: { setTheme(theme: string): void } }
          ).__testActions!.setTheme(theme),
        theme,
      );
      const toggle = project.$('[data-testid="virtual-project-toggle"]');
      await toggle.$(".lucide-folders-open").waitForExist();
      await project.saveScreenshot(
        join(process.env.SPARK_E2E_ARTIFACT_DIR!, `VP14-folders-open-${theme}.png`),
      );
      await toggle.click();
      await toggle.$(".lucide-folders").waitForExist();
      await project.saveScreenshot(
        join(process.env.SPARK_E2E_ARTIFACT_DIR!, `VP14-folders-closed-${theme}.png`),
      );
      await toggle.click();
      await workspaceTrigger.$(".lucide-folders").waitForExist();
      // Fix reason: after clicking the sidebar collapse button the pointer stays on the project row, so the project directory hover card pops up and covers the input area's
      // project entry (visible in the failure screenshot), and the click reports "element click intercepted". First move the pointer to the top-left corner of the viewport,
      // wait for the hover card to close and the entry to be clickable, then click. `$("body").moveTo({xOffset:1,yOffset:1})` cannot be used: in WDIO v9
      // the offset is relative to the element center, and with the CI window at 1024x768 the body center falls right inside the hover card, so the card never closes
      // (visible in the last frame of the Windows CI failure recording).
      await browser.action("pointer").move({ x: 0, y: 0, origin: "viewport" }).perform();
      await workspaceTrigger.waitForClickable({ timeout: 15000 });
      await workspaceTrigger.click();
      const menu = $('[data-testid="composer-project-menu"]');
      await menu.$('[data-project-name="E2E_VP14_PROJECT"] .lucide-folders').waitForDisplayed();
      await menu.saveScreenshot(
        join(process.env.SPARK_E2E_ARTIFACT_DIR!, `VP14-folders-composer-${theme}.png`),
      );
      await browser.keys("Escape");
      await menu.waitForDisplayed({ reverse: true });
      const edit = $('[data-testid="composer-edit-project"]');
      await edit.waitForDisplayed();
      await $('[data-branch-switcher-primary-icon="true"]').waitForDisplayed();
      const placement = await browser.execute(() => {
        const button = document.querySelector('[data-testid="composer-edit-project"]')!;
        const branch = button.parentElement!.querySelector(
          '[data-branch-switcher-primary-icon="true"]',
        )!.parentElement!;
        return {
          branchRight: branch.getBoundingClientRect().right,
          editLeft: button.getBoundingClientRect().left,
        };
      });
      expect(placement.editLeft).toBeGreaterThanOrEqual(placement.branchRight);
      await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "E2E_COMPOSER_EDIT_DRAFT");
      await browser.saveScreenshot(
        join(process.env.SPARK_E2E_ARTIFACT_DIR!, `VP14-composer-edit-${theme}.png`),
      );
      await edit.click();
      const name = $('[data-testid="virtual-project-name"]');
      await name.waitForDisplayed();
      expect(await name.getValue()).toBe("E2E_VP14_PROJECT");
      await browser.saveScreenshot(
        join(process.env.SPARK_E2E_ARTIFACT_DIR!, `VP14-project-editor-${theme}.png`),
      );
      await name.setValue("E2E_EDIT_CANCELLED");
      await $('//button[normalize-space(.)="Cancel" or normalize-space(.)="取消"]').click();
      await name.waitForDisplayed({ reverse: true });
      expect(await workspaceTrigger.getText()).toContain("E2E_VP14_PROJECT");
      if (theme === "zai-light") {
        const originalId = await project.getAttribute("data-project-id");
        await edit.click();
        await name.setValue("E2E_VP14_EDITED");
        await $('[data-testid="virtual-project-save"]').click();
        await name.waitForDisplayed({ reverse: true });
        const renamed = $('[data-project-name="E2E_VP14_EDITED"]');
        await renamed.waitForDisplayed();
        expect(await renamed.getAttribute("data-project-id")).toBe(originalId);
        expect(await workspaceTrigger.getText()).toContain("E2E_VP14_EDITED");
        expect(await input.getText()).toBe("E2E_COMPOSER_EDIT_DRAFT");
        await edit.click();
        await name.setValue("E2E_VP14_PROJECT");
        await $('[data-testid="virtual-project-save"]').click();
        await name.waitForDisplayed({ reverse: true });
        await project.waitForDisplayed();
      }
      expect(await input.getText()).toBe("E2E_COMPOSER_EDIT_DRAFT");
    }
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "@same.ts", {
      stabilizeLexicalCaretAtEnd: true,
    });
    const panel = $(`[data-testid="${TID_PROMPT_SUGGESTION_PANEL}"]`);
    await panel.waitForDisplayed();
    for (const root of roots) {
      const option = panel.$(`[data-option-id="file:${cssString(join(root, "src", "same.ts"))}"]`);
      await option.waitForDisplayed();
      expect(await option.getText()).toContain(basename(root));
    }
    const readMarkdown = () =>
      browser.execute(
        (testId) =>
          (
            document.querySelector(`[data-testid="${testId}"]`) as HTMLElement & {
              __forgeLexicalInputE2E?: { getText(): string };
            }
          )?.__forgeLexicalInputE2E?.getText(),
        TID_V4_COMPOSER_INPUT,
      );
    await panel
      .$(`[data-option-id="file:${cssString(join(roots[0]!, "src", "same.ts"))}"]`)
      .click();
    await browser.waitUntil(
      async () => (await readMarkdown())?.includes("[same.ts](./src/same.ts)") ?? false,
    );
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "@same.ts", {
      stabilizeLexicalCaretAtEnd: true,
    });
    await panel.waitForDisplayed();
    const second = panel.$(
      `[data-option-id="file:${cssString(join(roots[1]!, "src", "same.ts"))}"]`,
    );
    await second.click();
    expect(await input.$('[data-mention-category="files"]').getAttribute("data-mention-id")).toBe(
      `file:${join(roots[1]!, "src", "same.ts")}`,
    );
    // Fix reason: the link destination of mention markdown escapes a backslash as `\` (escapeMarkdownDestination),
    // so a Windows path must be escaped by the same rule before comparing.
    expect(await readMarkdown()).toContain(
      `[same.ts](${join(roots[1]!, "src", "same.ts").replaceAll("\\", "\\\\")})`,
    );
    await setInputValueByTestIdDom(
      TID_V4_COMPOSER_INPUT,
      "E2E_VP14_HISTORY: Reply with E2E_VP14_READY.",
    );
    await $(`[data-testid="${TID_V4_COMPOSER_SEND}"]`).click();
    await $('//*[normalize-space(.)="E2E_VP14_READY" and not(*)]').waitForDisplayed({
      timeout: 60_000,
    });
    const taskId = await browser.execute(() => {
      const state = (
        window as Window & {
          __forgeSessionStoreE2E?: {
            getState(): { workspaces: Record<string, { activeTaskId?: string | null }> };
          };
        }
      ).__forgeSessionStoreE2E?.getState();
      return (
        Object.values(state?.workspaces ?? {}).find((workspace) => workspace.activeTaskId)
          ?.activeTaskId ?? null
      );
    });
    expect(taskId).toBeTruthy();
    // New-from-top inherits the current project; here we explicitly enter the uncategorized draft, so as to cover the cross-project # candidates.
    await $('[data-testid="virtual-project-new-task"]').click();
    await input.waitForDisplayed();
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "#", {
      stabilizeLexicalCaretAtEnd: true,
    });
    await panel.waitForDisplayed();
    await panel.$(`[data-option-id="session:${taskId}"]`).waitForDisplayed();
    expect(await panel.getText()).toContain("E2E_VP14_PROJECT");
    await browser.saveScreenshot(
      join(process.env.SPARK_E2E_ARTIFACT_DIR!, "VP14-project-mentions.png"),
    );
    // Clear the query after the # candidate check ends; pressing only Escape would make the candidates pop up again when a project switch restores the draft, covering the project entry.
    await setInputValueByTestIdDom(TID_V4_COMPOSER_INPUT, "");
    await panel.waitForDisplayed({ reverse: true });
    await openLocalProjectEditor();
    await $('[data-testid="virtual-project-name"]').setValue("E2E_VP15_TARGET");
    await chooseProjectRoot(roots[1]!);
    await $('[data-testid="virtual-project-save"]').click();
    await $('[data-testid="project-folder-trust-confirm"]').waitForDisplayed();
    await $('[data-testid="project-folder-trust-confirm"]').click();
    const destination = $('[data-project-name="E2E_VP15_TARGET"]');
    await destination.waitForDisplayed();
    // After creation finishes, first publish the directory and then close trust/editor; wait for the overlay to exit, so the click is not intercepted by the old dialog.
    await $('[data-slot="dialog-overlay"]').waitForExist({ reverse: true });
    // PCD01 switches drafts across roots; the list appearing does not mean the new workspace's Composer has taken over.
    await waitForWorkspaceApp(roots[1]!, 30000);
    const destinationTrigger = $(`[data-testid="${TID_COMPOSER_WORKSPACE_TRIGGER}"]`);
    await browser.waitUntil(async () =>
      (await destinationTrigger.getText()).includes("E2E_VP15_TARGET"),
    );
    await destinationTrigger.waitForClickable();
    await destinationTrigger.click();
    const projectMenu = $('[data-testid="composer-project-menu"]');
    await projectMenu.$('[data-project-name="E2E_VP15_TARGET"] .lucide-folder').waitForDisplayed();
    await projectMenu
      .$('[data-project-name="E2E_VP14_PROJECT"] .lucide-folders')
      .waitForDisplayed();
    await browser.keys("Escape");
    await projectMenu.waitForDisplayed({ reverse: true });
    const targetId = await destination.getAttribute("data-project-id");
    const sourceId = await project.getAttribute("data-project-id");
    const row = project.$(`[data-testid="${testId(TID_TASK_ITEM, taskId!)}"]`);
    await row.waitForDisplayed();
    // Observe only native drag events; the test does not directly send organize commands or write dataTransfer.
    await browser.execute(() => {
      const trace: unknown[] = [];
      (window as Window & { __vp15DragTrace?: unknown[] }).__vp15DragTrace = trace;
      for (const name of ["dragstart", "dragenter", "dragover", "drop", "dragend"]) {
        document.addEventListener(name, (event) => {
          const e = event as DragEvent;
          if (trace.length < 100)
            trace.push({
              type: e.type,
              allowed: e.dataTransfer?.effectAllowed,
              effect: e.dataTransfer?.dropEffect,
              project: (e.target as HTMLElement)
                .closest?.("[data-project-id]")
                ?.getAttribute("data-project-id"),
            });
        });
      }
    });
    const readOwnership = () => {
      const db = new DatabaseSync(join(home, ".spark", "v2", "tasks-index.sqlite"), {
        readOnly: true,
      });
      try {
        return {
          task: db
            .prepare("SELECT project_id,workspace_path FROM tasks WHERE task_id=?")
            .get(taskId!),
          roots: db
            .prepare("SELECT root_path FROM project_roots WHERE project_id=? ORDER BY position")
            .all(targetId!),
        };
      } finally {
        db.close();
      }
    };
    const confirm = $(`[data-testid="${TID_CONFIRM_DIALOG_CONFIRM}"]`);
    const rowSelector = `[data-testid="${testId(TID_TASK_ITEM, taskId!)}"]`;
    const targetSelector = '[data-project-name="E2E_VP15_TARGET"]';
    const sourceSelector = '[data-project-name="E2E_VP14_PROJECT"]';
    try {
      for (const theme of ["zai-light", "zai-dark"]) {
        await browser.execute(
          (theme) =>
            (
              window as Window & { __testActions?: { setTheme(theme: string): void } }
            ).__testActions!.setTheme(theme),
          theme,
        );
        const before = await destination.getSize();
        await hoverSessionOnProject(rowSelector, sourceSelector);
        const sourceIndicator = project.$('[data-testid="project-session-drop-target"]');
        await sourceIndicator.waitForDisplayed();
        expect((await sourceIndicator.getSize()).height).toBeGreaterThan(40);
        await moveSessionPointer(`${sourceSelector} [data-testid="virtual-project-toggle"]`);
        await sourceIndicator.waitForDisplayed();
        await browser.saveScreenshot(
          join(process.env.SPARK_E2E_ARTIFACT_DIR!, `VP15-project-drop-${theme}.png`),
        );
        await project.saveScreenshot(
          join(process.env.SPARK_E2E_ARTIFACT_DIR!, `VP15-project-drop-panel-${theme}.png`),
        );
        await moveSessionPointer(`${targetSelector} [data-testid="virtual-project-toggle"]`);
        await destination.$('[data-testid="project-session-drop-target"]').waitForDisplayed();
        expect(await sourceIndicator.isExisting()).toBe(false);
        expect(await destination.getSize()).toEqual(before);
        // WebDriver's Escape does not cancel a native drag; leave the project before releasing, to avoid accidentally triggering the drop confirmation.
        await moveSessionPointer('[data-testid="task-new-button"]');
        await $('[data-testid="project-session-drop-target"]').waitForExist({ reverse: true });
        await browser.releaseActions();
        await $('[data-testid="project-session-drop-target"]').waitForExist({ reverse: true });
        expect(readOwnership().task).toEqual({ project_id: sourceId, workspace_path: roots[0] });
      }
      await row.dragAndDrop(destination.$('[data-testid="virtual-project-toggle"]'), {
        duration: 700,
      });
      await confirm.waitForDisplayed({ timeout: 8_000 });
      expect(await $('[data-testid="project-session-drop-target"]').isExisting()).toBe(false);
      await browser.keys("Escape");
      await confirm.waitForDisplayed({ reverse: true });
      expect(readOwnership()).toEqual({
        task: { project_id: sourceId, workspace_path: roots[0] },
        roots: [{ root_path: roots[1] }],
      });
      await row.dragAndDrop(destination.$('[data-testid="virtual-project-toggle"]'), {
        duration: 700,
      });
      await confirm.waitForDisplayed();
      await confirm.click();
      await destination.$(`[data-testid="${testId(TID_TASK_ITEM, taskId!)}"]`).waitForDisplayed();
      expect(readOwnership()).toEqual({
        task: { project_id: targetId, workspace_path: roots[0] },
        roots: [{ root_path: roots[1] }, { root_path: roots[0] }],
      });
      // The confirmation dialog's exit animation still receives the pointer; wait for it to exit before starting the next real drag.
      await confirm.waitForDisplayed({ reverse: true });
      await hoverSessionOnProject(`${targetSelector} ${rowSelector}`, sourceSelector);
      await project.$('[data-testid="project-session-drop-target"]').waitForDisplayed();
      await browser.performActions([
        {
          type: "pointer",
          id: "session-project-drag",
          parameters: { pointerType: "mouse" },
          actions: [{ type: "pointerUp", button: 0 }],
        },
      ]);
      await row.waitForDisplayed();
      expect(readOwnership().task).toEqual({ project_id: sourceId, workspace_path: roots[0] });
      expect(await $('[data-testid="project-session-drop-target"]').isExisting()).toBe(false);
      await row.click();
      await $('//*[normalize-space(.)="E2E_VP14_READY" and not(*)]').waitForDisplayed();
      await browser.saveScreenshot(
        join(process.env.SPARK_E2E_ARTIFACT_DIR!, "VP15-project-move.png"),
      );
    } finally {
      await browser.releaseActions();
      process.stderr.write(
        `VP15 native drag: ${JSON.stringify(await browser.execute(() => (window as Window & { __vp15DragTrace?: unknown[] }).__vp15DragTrace))}\n`,
      );
    }
  });
});

async function openLocalProjectEditor() {
  await $('[data-testid="project-section"]').moveTo();
  await $('[data-testid="virtual-project-add"]').click();
  await $('[data-testid="virtual-project-name"]').waitForDisplayed();
}
async function openComposerProjectEditor() {
  await $(`[data-testid="${TID_COMPOSER_WORKSPACE_TRIGGER}"]`).click();
  const menu = $('[data-testid="composer-project-menu"]');
  const create = menu.$('[data-testid="composer-create-project"]');
  // Fix reason: on the first frame of the Radix menu fade-in the element is shown but its text is empty, so an immediate getText reads ""; assert after the text is ready.
  await browser.waitUntil(async () => /^(创建项目|Create project)$/.test(await create.getText()), {
    timeout: 10_000,
    timeoutMsg: "创建项目菜单项文本未就绪",
  });
  await create.click();
  await menu.waitForDisplayed({ reverse: true });
  await $('[data-testid="virtual-project-name"]').waitForDisplayed();
}
async function chooseProjectRoot(path: string) {
  await selectNativeProjectDirectories([path]);
}

async function moveSessionPointer(selector: string) {
  const point = await browser.execute((selector) => {
    const r = document.querySelector(selector)!.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }, selector);
  await browser.performActions([
    {
      type: "pointer",
      id: "session-project-drag",
      parameters: { pointerType: "mouse" },
      actions: [{ type: "pointerMove", ...point, duration: 350 }],
    },
  ]);
  // The first entry triggers only dragenter; the second real movement triggers dragover, letting the browser adopt the target's move effect.
  await browser.performActions([
    {
      type: "pointer",
      id: "session-project-drag",
      parameters: { pointerType: "mouse" },
      actions: [{ type: "pointerMove", x: point.x + 1, y: point.y, duration: 0 }],
    },
  ]);
}
async function hoverSessionOnProject(source: string, target: string) {
  await browser.releaseActions();
  const point = await browser.execute((selector) => {
    const r = document.querySelector(selector)!.getBoundingClientRect();
    return { x: Math.round(r.left + 60), y: Math.round(r.top + r.height / 2) };
  }, source);
  await browser.performActions([
    {
      type: "pointer",
      id: "session-project-drag",
      parameters: { pointerType: "mouse" },
      actions: [
        { type: "pointerMove", ...point, duration: 0 },
        { type: "pointerDown", button: 0 },
        { type: "pointerMove", x: point.x + 10, y: point.y, duration: 100 },
      ],
    },
  ]);
  await moveSessionPointer(`${target} [data-testid="virtual-project-toggle"]`);
}
