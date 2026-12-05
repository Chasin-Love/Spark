import ElectronWorkerService, { launcher as ElectronLauncherService } from "wdio-electron-service";

import {
  initializeE2EElectronServiceBridge,
  registerE2EElectronServiceBridgeReload,
} from "./e2e-electron-service-lifecycle.js";

export const launcher: typeof ElectronLauncherService = ElectronLauncherService;

export default class ReloadAwareE2EElectronService extends ElectronWorkerService {
  private capabilities: WebdriverIO.Capabilities | null = null;
  private specs: string[] = [];
  private instance: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser | null = null;

  override async before(
    capabilities: WebdriverIO.Capabilities,
    specs: string[],
    instance: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser,
  ) {
    this.capabilities = capabilities;
    this.specs = specs;
    this.instance = instance;
    await this.initializeAndProbe(capabilities, specs, instance);
    if (!instance.isMultiremote) {
      // Bug root cause: reloadSession does not re-execute service.before; registering the current service instance's
      // onReload onto browser ensures the reload helper can explicitly rebuild the CDP bridge and complete the probe.
      registerE2EElectronServiceBridgeReload(
        instance as WebdriverIO.Browser,
        () => this.onReload(),
      );
    }
  }

  async onReload() {
    if (!this.capabilities || !this.instance) {
      throw new Error("Electron service reload 缺少首次 session 上下文");
    }

    // Bug root cause: WebdriverIO reloadSession only rebuilds the protocol session and does not rerun service.before;
    // the old CDP bridge stays bound to the exited Electron main process, so it must be rebuilt actively in onReload.
    await super.after();
    await this.initializeAndProbe(this.capabilities, this.specs, this.instance);
  }

  private async initializeAndProbe(
    capabilities: WebdriverIO.Capabilities,
    specs: string[],
    instance: WebdriverIO.Browser | WebdriverIO.MultiRemoteBrowser,
  ) {
    await initializeE2EElectronServiceBridge({
      initialize: async () => {
        await super.before(capabilities, specs, instance);
      },
      probe: async () => {
        if (instance.isMultiremote) {
          throw new Error("Desktop E2E readiness probe 不支持 multiremote root browser");
        }
        const result = await (instance as WebdriverIO.Browser).electron.execute((electron) => ({
          appName: electron.app.getName(),
          pid: process.pid,
        }));
        if (!result || typeof result.pid !== "number" || result.pid <= 0) {
          throw new Error(
            `Electron service readiness probe 返回非法结果: ${JSON.stringify(result)}`,
          );
        }
      },
      reset: async () => {
        await super.after();
      },
    });
  }
}
