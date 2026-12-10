import { randomBytes } from "node:crypto";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  TID_SETTINGS_PAGE,
  TID_SETTINGS_SECTION_NAV,
  TID_TASK_SETTINGS_BUTTON,
  testId,
} from "@spark/shared/test-ids";
import {
  clearAppData,
  clickTestIdByDom,
  getE2EAppDataPaths,
  waitForTestIdByDom,
} from "#e2e/helpers/desktop-app";
import {
  readRemoteContainerFile,
  readRemoteDockerContainer,
  remoteContainerPathExists,
  writeRemoteContainerFile,
} from "#e2e/helpers/remote-docker-target";
import {
  connectSSHWorkspace,
  prepareSSHConnectionPage,
  readSSHRuntimeConfig,
} from "#e2e/helpers/ssh-remote-p0";
import { prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

// DSYNC-04: Settings -> Data sync -> device -> push skills (docs/remote/data-sync.md).
// The remote is a real Linux container provided by the local Docker runner (or the server queue); remote assertions use docker exec to read ~/.spark in the container.
const CASE_MARKER = "E2E_DSYNC_04_SKILL_PUSH";
const NEW_SKILL = "e2e-dsync-new";
const DIFF_SKILL = "e2e-dsync-diff";
const REMOTE_SKILLS = "/home/dev/.spark/skills";
const BATCH_OK_SKILL = "e2e-dsync-batch-a";
const BATCH_FAIL_SKILL = "e2e-dsync-batch-b";
// Skills go in batches of at most 20MB: a small skill + a skill near 20MB exceed the limit and are split into two batches. The second batch contains an unreadable file and fails at local export,
// so no large archive needs to be transferred.
const BATCH_FAIL_PAYLOAD_BYTES = 20 * 1024 * 1024 - 1024;
const LOCAL_MARKER = `${CASE_MARKER}_LOCAL`;
const REMOTE_MARKER = `${CASE_MARKER}_REMOTE`;
// DSYNC-04-03: nested skills. The child skill's name sorts before the parent alphabetically, so in the popup's default order the child skill is imported first.
const NESTED_DIR = "e2e-dsync-nest";
const NESTED_PARENT = "e2e-dsync-nest-parent";
const NESTED_CHILD = "e2e-dsync-nest-child";
const NESTED_MARKER = `${CASE_MARKER}_NESTED`;
// DSYNC-04-05: open from the data sync page, minimize, and then push on the skills settings page; the settings page list refreshes with the push result.
const REFRESH_SKILL = "e2e-dsync-refresh";
const REMOTE_ONLY_SKILL = "e2e-dsync-remote-only";

function skillMarkdown(name: string, body: string): string {
  return `---\nname: ${name}\ndescription: ${name} for data sync e2e\n---\n${body}\n`;
}

async function writeLocalSkill(name: string, body: string): Promise<void> {
  const dir = join(getE2EAppDataPaths().homeDir, ".spark", "skills", name);
  await mkdir(join(dir, "references"), { recursive: true });
  await writeFile(join(dir, "SKILL.md"), skillMarkdown(name, body));
  await writeFile(join(dir, "references", "note.md"), `${body} reference\n`);
}

/** Write a skill under the local skills root by relative directory (the directory name may differ from name, e.g. nested skills). */
async function writeLocalSkillAt(directoryName: string, name: string, body: string) {
  const dir = join(getE2EAppDataPaths().homeDir, ".spark", "skills", ...directoryName.split("/"));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "SKILL.md"), skillMarkdown(name, body));
}

/** From anywhere on the settings page open the online device's data sync popup and switch to the skills category. */
async function openDeviceSkills(): Promise<void> {
  if (!(await $(`[data-testid="${TID_SETTINGS_PAGE}"]`).isExisting())) {
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 30_000 });
    await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 30_000 });
  }
  await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "dataSync"), {
    timeout: 30_000,
    timeoutMsg: `${CASE_MARKER}: 设置页没有数据同步分区`,
  });
  await waitForTestIdByDom("remote-sync-device-list", {
    timeout: 60_000,
    timeoutMsg: `${CASE_MARKER}: 数据同步页没有在线设备`,
  });
  await clickTestIdByDom("remote-sync-device-action");
  await waitForTestIdByDom("remote-sync-dialog", { timeout: 30_000 });
  await clickTestIdByDom("remote-sync-tab-skills");
}

async function readRowState(key: string) {
  return await browser.execute((rowTestId) => {
    const row = document.querySelector<HTMLButtonElement>(`[data-testid="${rowTestId}"]`);
    return row
      ? {
          status: row.dataset.syncStatus ?? null,
          checked: row.getAttribute("aria-checked"),
          disabled: row.disabled,
          text: row.textContent ?? "",
        }
      : null;
  }, `remote-sync-row-${key}`);
}

async function waitForRowStatus(key: string, status: string, timeoutMsg: string) {
  await browser.waitUntil(async () => (await readRowState(key))?.status === status, {
    timeout: 60_000,
    timeoutMsg: `${CASE_MARKER}: ${timeoutMsg}`,
  });
  return (await readRowState(key))!;
}

async function readButtonText(buttonTestId: string): Promise<string> {
  return await browser.execute(
    (id) => document.querySelector(`[data-testid="${id}"]`)?.textContent?.trim() ?? "",
    buttonTestId,
  );
}

/** The three sections of the settings page share the plugin container with forceMount; look only at the currently visible skill names. */
async function isSkillNameVisible(name: string): Promise<boolean> {
  return await browser.execute(
    (skillName) =>
      Array.from(document.querySelectorAll("span")).some(
        (element) =>
          element.textContent?.trim() === skillName && element.getClientRects().length > 0,
      ),
    name,
  );
}

async function pushSkillsAndWait(): Promise<void> {
  await clickTestIdByDom("remote-sync-push", {
    timeout: 30_000,
    timeoutMsg: `${CASE_MARKER}: 推送技能按钮不可用`,
  });
  await browser.waitUntil(async () => (await readButtonText("remote-sync-push")) === "再次同步", {
    timeout: 120_000,
    timeoutMsg: `${CASE_MARKER}: 推送技能没有完成`,
  });
}

/** Screenshots for dark and light themes x Chinese and English x wide / narrow windows, for manual review of label readability and the narrow-window horizontal tabs. */
async function captureDialogScreenshots(): Promise<void> {
  const artifactDir = process.env.SPARK_E2E_ARTIFACT_DIR?.trim();
  if (!artifactDir) return;
  const dir = resolve(artifactDir, "dsync-04");
  await mkdir(dir, { recursive: true });
  for (const locale of ["zh-CN", "en-US"]) {
    for (const theme of ["light", "dark"]) {
      await browser.execute(
        (language, color) => {
          const actions = (
            window as Window & {
              __testActions?: { setLocale(locale: string): void; setTheme(theme: string): void };
            }
          ).__testActions;
          actions?.setLocale(language);
          actions?.setTheme(color);
        },
        locale,
        theme,
      );
      for (const width of [1440, 700]) {
        await browser.electron.execute((electron, size) => {
          electron.BrowserWindow.getAllWindows()
            .find((window) => window.isVisible())
            ?.setSize(size, 900);
        }, width);
        await browser.executeAsync((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
        await browser.saveScreenshot(join(dir, `skills-${locale}-${theme}-${width}.png`));
      }
    }
  }
  await browser.execute(() => {
    const actions = (
      window as Window & {
        __testActions?: { setLocale(locale: string): void; setTheme(theme: string): void };
      }
    ).__testActions;
    actions?.setLocale("zh-CN");
    actions?.setTheme("light");
  });
  await browser.electron.execute((electron) => {
    electron.BrowserWindow.getAllWindows()
      .find((window) => window.isVisible())
      ?.setSize(1440, 900);
  });
}

describe(`${CASE_MARKER}: 数据同步页推送技能`, () => {
  /** The remote is already connected within this spec: later cases reuse the same connection; when a single case runs alone it connects by itself. */
  let connected = false;

  async function ensureConnected(): Promise<void> {
    if (connected) return;
    const config = readSSHRuntimeConfig(CASE_MARKER);
    await prepareSSHConnectionPage(CASE_MARKER);
    await prepareV4ConversationE2E({ skipProvider: true });
    await connectSSHWorkspace({
      caseMarker: CASE_MARKER,
      config,
      workspacePath: config.workspacePaths[0],
    });
    connected = true;
  }

  after(async () => {
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("DSYNC-04-01/02 推送新技能写入远端；远端不同内容默认不覆盖，手动勾选后才覆盖", async function () {
    this.timeout(20 * 60_000);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    const container = readRemoteDockerContainer(CASE_MARKER);
    const workspacePath = config.workspacePaths[0];

    await writeLocalSkill(NEW_SKILL, LOCAL_MARKER);
    await writeLocalSkill(DIFF_SKILL, LOCAL_MARKER);
    await writeRemoteContainerFile(
      container,
      `${REMOTE_SKILLS}/${DIFF_SKILL}/SKILL.md`,
      skillMarkdown(DIFF_SKILL, REMOTE_MARKER),
    );

    await prepareSSHConnectionPage(CASE_MARKER);
    await prepareV4ConversationE2E({ skipProvider: true });
    await connectSSHWorkspace({ caseMarker: CASE_MARKER, config, workspacePath });
    connected = true;

    // Settings -> Data & statistics -> Data sync (first item of the group) -> online device row.
    await clickTestIdByDom(TID_TASK_SETTINGS_BUTTON, { timeout: 30_000 });
    await waitForTestIdByDom(TID_SETTINGS_PAGE, { timeout: 30_000 });
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "dataSync"), {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 设置页没有数据同步分区`,
    });
    await waitForTestIdByDom("remote-sync-device-list", {
      timeout: 60_000,
      timeoutMsg: `${CASE_MARKER}: 数据同步页没有在线设备`,
    });
    const deviceRow = await browser.execute(() => {
      const row = document.querySelector<HTMLElement>(
        '[data-testid="remote-sync-device-list"] [data-source-server-id]',
      );
      return {
        text: row?.textContent ?? "",
        count: document.querySelectorAll("[data-source-server-id]").length,
      };
    });
    expect(deviceRow.count).toBe(1);
    expect(deviceRow.text).toContain("SSH");
    expect(deviceRow.text).toContain("尚未同步");

    await clickTestIdByDom("remote-sync-device-action");
    await waitForTestIdByDom("remote-sync-dialog", { timeout: 30_000 });
    expect(await $('[data-testid="remote-sync-tab-sessions"]').isExisting()).toBe(false);
    expect(await $('[data-testid="remote-sync-tab-memory"]').isExisting()).toBe(false);
    expect(await $('[data-testid="remote-sync-direction"]').isExisting()).toBe(false);

    await clickTestIdByDom("remote-sync-tab-skills");
    const newRow = await waitForRowStatus(NEW_SKILL, "push", "新技能没有显示为「推送」");
    expect(newRow.checked).toBe("true");
    const diffRow = await waitForRowStatus(DIFF_SKILL, "difference", "不同内容没有显示为「差异」");
    expect(diffRow.checked).toBe("false");
    expect(diffRow.text).toContain("内容不同");

    // Minimizing only collapses the modal layer; leaving the data sync page and restoring from the device entry still gives the original category and selection.
    await clickTestIdByDom("remote-sync-minimize");
    await waitForTestIdByDom("remote-sync-minimized");
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "general"));
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "dataSync"));
    await clickTestIdByDom("remote-sync-device-action");
    await waitForTestIdByDom("remote-sync-dialog");
    expect(await $('[data-testid="remote-sync-tab-skills"]').getAttribute("aria-current")).toBe(
      "page",
    );
    expect((await readRowState(NEW_SKILL))?.checked).toBe("true");
    expect((await readRowState(DIFF_SKILL))?.checked).toBe("false");

    // DSYNC-04-01: by default push only new skills, and different content already on the remote stays unchanged.
    await pushSkillsAndWait();
    await waitForRowStatus(NEW_SKILL, "synced", "推送后新技能没有变为「已同步」");
    expect(
      await readRemoteContainerFile(container, `${REMOTE_SKILLS}/${NEW_SKILL}/SKILL.md`),
    ).toContain(LOCAL_MARKER);
    expect(
      await readRemoteContainerFile(container, `${REMOTE_SKILLS}/${NEW_SKILL}/references/note.md`),
    ).toContain(LOCAL_MARKER);
    expect(
      await readRemoteContainerFile(container, `${REMOTE_SKILLS}/${DIFF_SKILL}/SKILL.md`),
    ).toContain(REMOTE_MARKER);

    await captureDialogScreenshots();

    // DSYNC-04-02: only after manually ticking the yellow "Diff" item is the remote overwritten.
    await clickTestIdByDom(`remote-sync-row-${DIFF_SKILL}`);
    expect((await readRowState(DIFF_SKILL))?.checked).toBe("true");
    await pushSkillsAndWait();
    await waitForRowStatus(DIFF_SKILL, "synced", "覆盖后差异项没有变为「已同步」");
    const overwritten = await readRemoteContainerFile(
      container,
      `${REMOTE_SKILLS}/${DIFF_SKILL}/SKILL.md`,
    );
    expect(overwritten).toContain(LOCAL_MARKER);
    expect(overwritten).not.toContain(REMOTE_MARKER);
    expect(
      await remoteContainerPathExists(
        container,
        `${REMOTE_SKILLS}/${DIFF_SKILL}/references/note.md`,
      ),
    ).toBe(true);

    // The push result is written back to the device sync state, and the device row updates right away.
    await clickTestIdByDom("remote-sync-tab-overview");
    await clickTestIdByDom("remote-sync-close");
    await browser.waitUntil(
      async () =>
        await browser.execute(() =>
          (
            document.querySelector('[data-testid="remote-sync-device-status"]')?.textContent ?? ""
          ).includes("已同步"),
        ),
      { timeout: 30_000, timeoutMsg: `${CASE_MARKER}: 设备行没有显示上次同步时间` },
    );
  });

  it("DSYNC-04-03 父子技能同时推送到空远端：两个技能都写入，两行都变为「已同步」", async function () {
    this.timeout(20 * 60_000);
    const container = readRemoteDockerContainer(CASE_MARKER);
    // Source nesting: the parent skill directory also contains an independent child skill; the remote has neither skill.
    await writeLocalSkillAt(NESTED_DIR, NESTED_PARENT, `${NESTED_MARKER} parent`);
    await writeLocalSkillAt(`${NESTED_DIR}/child`, NESTED_CHILD, `${NESTED_MARKER} child`);
    expect(await remoteContainerPathExists(container, `${REMOTE_SKILLS}/${NESTED_DIR}`)).toBe(
      false,
    );

    await ensureConnected();
    await openDeviceSkills();
    const childRow = await waitForRowStatus(NESTED_CHILD, "push", "子技能没有显示为「推送」");
    const parentRow = await waitForRowStatus(NESTED_PARENT, "push", "父技能没有显示为「推送」");
    expect(childRow.checked).toBe("true");
    expect(parentRow.checked).toBe("true");

    await pushSkillsAndWait();
    await waitForRowStatus(NESTED_PARENT, "synced", "推送后父技能没有变为「已同步」");
    await waitForRowStatus(NESTED_CHILD, "synced", "推送后子技能没有变为「已同步」");
    expect(
      await readRemoteContainerFile(container, `${REMOTE_SKILLS}/${NESTED_DIR}/SKILL.md`),
    ).toContain(`${NESTED_MARKER} parent`);
    expect(
      await readRemoteContainerFile(container, `${REMOTE_SKILLS}/${NESTED_DIR}/child/SKILL.md`),
    ).toContain(`${NESTED_MARKER} child`);
    expect(await $('[data-testid="remote-sync-failure-summary"]').isExisting()).toBe(false);

    // The close button is at the bottom of the overview page.
    await clickTestIdByDom("remote-sync-tab-overview");
    await clickTestIdByDom("remote-sync-close");
  });

  it("DSYNC-04-04 后一批导出失败时，前一批照常写入并显示「已同步」，只有失败批的项标为失败", async function () {
    this.timeout(15 * 60_000);
    const container = readRemoteDockerContainer(CASE_MARKER);
    // Continuing DSYNC-04-01/02: still on the data sync page, device online. The second skill contains an unreadable file, so the local read fails at export.
    await writeLocalSkill(BATCH_OK_SKILL, LOCAL_MARKER);
    await writeLocalSkill(BATCH_FAIL_SKILL, LOCAL_MARKER);
    const skillsRoot = join(getE2EAppDataPaths().homeDir, ".spark", "skills");
    await writeFile(join(skillsRoot, BATCH_OK_SKILL, "payload.bin"), randomBytes(4096));
    const unreadable = join(skillsRoot, BATCH_FAIL_SKILL, "payload.bin");
    await writeFile(unreadable, Buffer.alloc(BATCH_FAIL_PAYLOAD_BYTES));
    await chmod(unreadable, 0o000);
    try {
      await clickTestIdByDom("remote-sync-device-action");
      await waitForTestIdByDom("remote-sync-dialog", { timeout: 30_000 });
      await clickTestIdByDom("remote-sync-tab-skills");
      expect(
        (await waitForRowStatus(BATCH_OK_SKILL, "push", "第一批技能没有显示为「推送」")).checked,
      ).toBe("true");
      expect(
        (await waitForRowStatus(BATCH_FAIL_SKILL, "push", "第二批技能没有显示为「推送」")).checked,
      ).toBe("true");

      await clickTestIdByDom("remote-sync-push", {
        timeout: 30_000,
        timeoutMsg: `${CASE_MARKER}: 推送技能按钮不可用`,
      });
      // The first batch has been written to the remote: after the push the list refreshes and that row becomes "Synced"; only the second batch's item shows a failure reason.
      await waitForRowStatus(BATCH_OK_SKILL, "synced", "前一批写入的技能没有变为「已同步」");
      await browser.waitUntil(
        async () => (await readRowState(BATCH_FAIL_SKILL))?.text.includes("同步失败") ?? false,
        { timeout: 60_000, timeoutMsg: `${CASE_MARKER}: 失败批的技能没有显示失败原因` },
      );
      const summary = await browser.execute(
        () =>
          document.querySelector('[data-testid="remote-sync-failure-summary"]')?.textContent ?? "",
      );
      expect(summary).toContain("1 项失败");
      expect(await $('[data-testid="remote-sync-push-error"]').isExisting()).toBe(false);
      expect(
        await readRemoteContainerFile(container, `${REMOTE_SKILLS}/${BATCH_OK_SKILL}/SKILL.md`),
      ).toContain(LOCAL_MARKER);
      expect(
        await remoteContainerPathExists(container, `${REMOTE_SKILLS}/${BATCH_FAIL_SKILL}`),
      ).toBe(false);
      await clickTestIdByDom("remote-sync-tab-overview");
      await clickTestIdByDom("remote-sync-close");
    } finally {
      await chmod(unreadable, 0o644);
    }
  });

  it("DSYNC-04-05 最小化后切到技能设置页，从状态条恢复并推送：技能设置页列表随推送结果刷新", async function () {
    this.timeout(15 * 60_000);
    const container = readRemoteDockerContainer(CASE_MARKER);
    await writeLocalSkill(REFRESH_SKILL, LOCAL_MARKER);
    await writeRemoteContainerFile(
      container,
      `${REMOTE_SKILLS}/${REMOTE_ONLY_SKILL}/SKILL.md`,
      skillMarkdown(REMOTE_ONLY_SKILL, REMOTE_MARKER),
    );

    await ensureConnected();
    // Open from the data sync page: this entry carries no page refresh callback. Tick only the new skill, to avoid pushing the large skill left by earlier cases.
    await openDeviceSkills();
    await waitForRowStatus(REFRESH_SKILL, "push", "新技能没有显示为「推送」");
    await clickTestIdByDom("remote-sync-clear");
    await clickTestIdByDom(`remote-sync-row-${REFRESH_SKILL}`);
    expect((await readRowState(REFRESH_SKILL))?.checked).toBe("true");
    await clickTestIdByDom("remote-sync-minimize");
    await waitForTestIdByDom("remote-sync-minimized");

    // The skills settings page reads the remote user Scope: it shows the remote-only skill, and has no new skill pending push yet.
    await clickTestIdByDom(testId(TID_SETTINGS_SECTION_NAV, "skill"), {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 设置页没有技能分区`,
    });
    await browser.waitUntil(() => isSkillNameVisible(REMOTE_ONLY_SKILL), {
      timeout: 60_000,
      timeoutMsg: `${CASE_MARKER}: 技能设置页没有显示远端独有技能，Scope 不是远端用户`,
    });
    expect(await isSkillNameVisible(REFRESH_SKILL)).toBe(false);

    // Restore the same popup from the status bar and push.
    await clickTestIdByDom("remote-sync-minimized");
    await waitForTestIdByDom("remote-sync-dialog", { timeout: 30_000 });
    expect(await $('[data-testid="remote-sync-tab-skills"]').getAttribute("aria-current")).toBe(
      "page",
    );
    await pushSkillsAndWait();
    await waitForRowStatus(REFRESH_SKILL, "synced", "推送后新技能没有变为「已同步」");
    expect(
      await readRemoteContainerFile(container, `${REMOTE_SKILLS}/${REFRESH_SKILL}/SKILL.md`),
    ).toContain(LOCAL_MARKER);

    // Close the popup without clicking refresh: the skills settings page has already re-read the remote list per the push result.
    await $('[data-testid="remote-sync-dialog"] [data-slot="dialog-close"]').click();
    await browser.waitUntil(
      async () => !(await $('[data-testid="remote-sync-dialog"]').isExisting()),
      { timeout: 15_000, timeoutMsg: `${CASE_MARKER}: 数据同步弹窗没有关闭` },
    );
    await browser.waitUntil(() => isSkillNameVisible(REFRESH_SKILL), {
      timeout: 30_000,
      timeoutMsg: `${CASE_MARKER}: 推送结束后技能设置页没有刷新出新技能`,
    });
  });
});
