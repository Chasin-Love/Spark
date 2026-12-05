import { DatabaseSync } from "node:sqlite";
import { basename, join } from "node:path";
import { isE2EHomeDirName } from "#e2e/helpers/e2e-runtime-paths";
import { DEFAULT_WORKSPACE } from "#e2e/helpers/desktop-app";

import { loginWithApiKey, prepareV4ConversationE2E } from "#e2e/helpers/v4-conversation";

/** Verifies only the offline entry and real sidebar interaction; SSH execution and phone shared-host use their own chain cases. */
describe("远程单目录项目展示", () => {
  before(async function () {
    this.timeout(120_000);
    await prepareV4ConversationE2E({ skipProvider: true });
    const home = process.env.SPARK_E2E_HOME_DIR;
    // Root cause: the old guard accepted only manually run directory names, and rejected the isolated HOME the queue allocates per batch/case.
    // This case verifies only the offline cache and can be run by an ordinary runner; it still requires the unified isolated HOME prefix.
    // Fix reason: the old guard recognized only the `.e2e-home-` prefix; on Windows CI without SPARK_E2E_HOME_DIR the default HOME is
    // `.e2e-home`, and before threw directly. Use isE2EHomeDirName uniformly, accepting only `.e2e-home` and `.e2e-home-*`.
    const isolatedRunnerHome = home && isE2EHomeDirName(basename(home));
    if (
      !home ||
      (!basename(home).startsWith("zcode-remote-project-policy-e2e-") && !isolatedRunnerHome)
    )
      throw new Error("isolated HOME required");
    const db = new DatabaseSync(join(home, ".spark/v2/tasks-index.sqlite"));
    try {
      db.exec("BEGIN IMMEDIATE");
      db.prepare(
        "INSERT INTO projects(project_id,host_id,name,position,created_at,updated_at) VALUES('e2e-vpr-local','local','E2E_VPR_LOCAL',0,1,1)",
      ).run();
      db.prepare(
        "INSERT INTO project_roots(project_id,root_path,position,is_primary) VALUES('e2e-vpr-local',?,0,1),('e2e-vpr-local',?,1,0)",
      ).run(DEFAULT_WORKSPACE, join(DEFAULT_WORKSPACE, "extra"));
      for (const device of ["a", "b"]) {
        const host = `remote:server:e2e-vpr-${device}`;
        // An offline entry with no line renders only the cache; the case must not fake a connection to claim SSH was verified.
        db.prepare(
          "INSERT INTO hosts(host_id,kind,membership_id,position,target_json) VALUES(?,'server',?,?,?)",
        ).run(
          host,
          `member-${device}`,
          device === "a" ? 1 : 2,
          JSON.stringify({
            kind: "server",
            name: `Device ${device}`,
            url: `http://127.0.0.1:1/${device}`,
          }),
        );
        db.prepare(
          "INSERT INTO remote_project_entries(entry_id,host_id,remote_project_id,cached_name,cached_roots_json,last_synced_at) VALUES(?,?,?,?,?,1)",
        ).run(
          `entry-${device}`,
          host,
          `e2e-vpr-${device}`,
          `E2E_VPR_${device.toUpperCase()}`,
          JSON.stringify([{ rootPath: "/same", isPrimary: true, position: 0 }]),
        );
      }
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    await refreshSidebar();
    try {
      await $('[data-project-id="e2e-vpr-b"]').waitForDisplayed({ timeout: 15_000 });
    } catch (error) {
      console.error("VPR DOM", await browser.execute(() => document.body.innerText));
      await browser.saveScreenshot(join(home, "session-vpr-failure.png"));
      throw error;
    }
  });

  it("VPR01：跨设备离线排序、刷新及移除入口，侧栏不出现 Host 分组", async () => {
    expect(await $('[data-testid="remote-project-host"]').isExisting()).toBe(false);
    expect(await $$('[data-testid="project-device"]')).toHaveLength(2);
    const order = () =>
      browser.execute(() =>
        [...document.querySelectorAll('[data-testid="project-section"] [data-project-id]')].map(
          (row) => row.getAttribute("data-project-id"),
        ),
      );
    const before = await order();
    const coords = await browser.execute(() => {
      const rect = (id: string) =>
        document
          .querySelector(`[data-project-id="${id}"] [data-testid="virtual-project-toggle"]`)!
          .getBoundingClientRect();
      const a = rect("e2e-vpr-a"),
        b = rect("e2e-vpr-b");
      return {
        x: Math.round(b.x + 40),
        from: Math.round(b.y + b.height / 2),
        to: Math.round(a.y + a.height / 2),
      };
    });
    await browser.performActions([
      {
        type: "pointer",
        id: "project-mouse",
        parameters: { pointerType: "mouse" },
        actions: [
          { type: "pointerMove", duration: 0, x: coords.x, y: coords.from },
          { type: "pointerDown", button: 0 },
          { type: "pointerMove", duration: 100, x: coords.x, y: coords.from - 8 },
          { type: "pointerMove", duration: 200, x: coords.x, y: coords.to },
          { type: "pointerUp", button: 0 },
        ],
      },
    ]);
    await browser.releaseActions();
    await browser.waitUntil(async () => JSON.stringify(await order()) !== JSON.stringify(before));
    const sorted = await order();
    expect(sorted.indexOf("e2e-vpr-b")).toBeLessThan(sorted.indexOf("e2e-vpr-a"));
    await refreshSidebar();
    await $('[data-project-id="e2e-vpr-b"]').waitForDisplayed({ timeout: 45_000 });
    expect(await order()).toEqual(sorted);
    const row = $('[data-project-id="e2e-vpr-b"]');
    // The project cache arrives first and the device state later; assert on the real offline projection, and do not treat a row existing as the state being ready.
    await browser.waitUntil(
      async () => (await row.getAttribute("data-connection-state")) === "offline",
    );
    expect(await row.$('[data-testid="virtual-project-create-task"]').isExisting()).toBe(false);
    const readOrderPreference = () =>
      browser.execute(
        () =>
          JSON.parse(localStorage.getItem("spark-project-sidebar-preferences") ?? "{}")
            .order as string[],
      );
    const preferenceBefore = await readOrderPreference();
    await row.moveTo();
    await row.$('[data-testid="virtual-project-menu"]').click();
    await $('[data-testid="virtual-project-remove-entry"]').click();
    await row.waitForExist({ reverse: true });
    // 2026-10-15 ruled to keep the sort key of temporarily invisible projects; deleting the key early would make old directory rows jump to the end of the list.
    expect(await readOrderPreference()).toEqual(preferenceBefore);
    expect(await order()).toEqual(sorted.filter((id) => id !== "e2e-vpr-b"));
    await refreshSidebar();
    await $('[data-project-id="e2e-vpr-a"]').waitForDisplayed();
    expect(await row.isExisting()).toBe(false);
    expect(await order()).toEqual(sorted.filter((id) => id !== "e2e-vpr-b"));
  });
});

async function refreshSidebar() {
  await browser.refresh();
  const login = $('[data-testid="login-use-api-key-button"]');
  // The last round already removed B, so the refresh barrier must wait for a stable project partition, and must not wait for the deleted object under test to revive.
  const project = $('[data-testid="project-section"]');
  await browser.waitUntil(
    async () => (await login.isDisplayed()) || (await project.isDisplayed()),
    { timeout: 45_000 },
  );
  if (await login.isDisplayed()) await loginWithApiKey();
  await project.waitForDisplayed({ timeout: 45_000 });
}
