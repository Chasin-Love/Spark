import type { SparkApp } from "../app/types.js";
import type { ForgeProtocolAgentDependencies } from "./server-types.js";

/** Holds app resources rather than business sessions; temporary workspace apps and apps not yet registered belong to this owner too. */
export class ProtocolRuntimeResources {
  private stopping = false;
  private readonly apps = new Set<SparkApp>();
  private closePromise?: Promise<void>;

  constructor(private readonly factory: ForgeProtocolAgentDependencies["createSparkApp"]) {}

  readonly create: ForgeProtocolAgentDependencies["createSparkApp"] = async (options) => {
    this.assertServing();
    const app = await this.factory(options);
    const originalClose = app.close?.bind(app);
    let closing: Promise<void> | undefined;
    app.close = () => {
      closing ??= Promise.resolve().then(async () => {
        try {
          await originalClose?.();
        } finally {
          this.apps.delete(app);
        }
      });
      return closing;
    };
    this.apps.add(app);
    if (this.stopping) {
      // A create that began before EOF and returns after EOF must not become a usable session again, nor lose its resources.
      await this.stopApp(app);
      this.assertServing();
    }
    return app;
  };

  assertServing(): void {
    if (this.stopping) throw new Error("Forge Protocol runtime is stopping");
  }

  close(): Promise<void> {
    this.stopping = true;
    this.closePromise ??= Promise.resolve().then(async () => {
      const results = await Promise.allSettled([...this.apps].map((app) => this.stopApp(app)));
      const errors = results
        .filter((result) => result.status === "rejected")
        .map((result) => result.reason);
      if (errors.length) throw new AggregateError(errors, "Protocol apps shutdown failed");
    });
    return this.closePromise;
  }

  private async stopApp(app: SparkApp): Promise<void> {
    try {
      app.runtime.beginShutdown();
      app.runtime.stopActiveForegroundExecution?.({ reason: "Protocol runtime stopping" });
    } finally {
      await app.close?.();
    }
  }
}
