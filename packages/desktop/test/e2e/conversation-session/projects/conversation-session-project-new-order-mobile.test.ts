// PRO02 is an independent spec: it creates a new project, switches the current workspace and opens the remote control dialog, and does not restore these states on a mid-way failure.
// Originally it shared one app with VP13 in the same file, and a PRO02 failure would make VP13 fail with it for not finding the default workspace;
// the independent spec has the isolated HOME reset by beforeSession, and no longer needs to restore state for later cases.
import { clearAppData } from "#e2e/helpers/desktop-app";
import { verifyNewProjectOrderOnMobile } from "#e2e/helpers/project-new-order";
import { restoreHandoffProbes } from "#e2e/helpers/remote-project-handoff-probe";

describe("虚拟项目手机 shared-host 新项目排序", () => {
  after(async () => {
    await restoreHandoffProbes();
    await clearAppData();
  });
  it("PRO02：新项目在桌面和手机前插，保留旧手动顺序及重载结果", async function () {
    this.timeout(180_000);
    await verifyNewProjectOrderOnMobile();
  });
});
